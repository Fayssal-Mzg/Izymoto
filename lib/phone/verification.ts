import { createHash } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { AdminAuthError, getAdminAuth, getAdminFirestore } from "@/lib/firebase/admin-server";
import { allowedCountryOf } from "@/lib/phone/countries";
import { isE164, toE164 } from "@/lib/phone/e164";

// Vérification du téléphone par SMS (lot M4b2, D-034). Le SMS part de l'appli par Firebase Authentication ; le
// serveur (1) autorise chaque envoi en tenant les plafonds, (2) lit le numéro vérifié dans le JETON Firebase et
// l'écrit dans users/{uid}. L'appli n'écrit jamais `phoneVerified` : les règles Firestore ne l'autorisent pas.
//
// Collection RÉSERVÉE AU SERVEUR (aucune règle d'ouverture, refus par défaut) :
// - phoneSendLimits/{n_<empreinte du numéro> | d_<empreinte de l'appareil> | u_<uid>} -> { sends: [ms], expiresAt }
//   (la dernière : + `numbers` { empreinte du numéro: ms }, preuve qu'un envoi a été autorisé pour ce compte).
// Aucun numéro en clair ; empreintes SHA-256 salées d'une constante (pas un secret : un numéro a peu d'entropie,
// d'où la conservation de 24 h seulement, `expiresAt` pouvant servir à une règle de durée de vie Firestore).

export const PHONE_SEND_LIMITS = "phoneSendLimits";
export const MAX_SENDS_PER_NUMBER_PER_HOUR = 3;
export const MAX_SENDS_PER_NUMBER_PER_DAY = 5;
export const MAX_SENDS_PER_DEVICE_PER_DAY = 5;
export const MAX_SENDS_PER_ACCOUNT_PER_DAY = 5;
export const RESEND_DELAY_SECONDS = 60;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export class PhoneError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "PhoneError";
  }
}

const sha = (prefix: string, value: string) => createHash("sha256").update(`izymoto-phone-v1:${prefix}:${value}`).digest("hex");
export const numberHash = (e164: string) => sha("n", e164);
export const deviceHash = (deviceId: string) => sha("d", deviceId);

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

export interface AuthorizeInput {
  phoneNumber: string; // E.164
  deviceId: string;
}

// Corps de requête -> entrée validée. Pays refusé / format invalide -> PhoneError 400. Tout autre champ est ignoré.
export function parseAuthorizeBody(body: unknown): AuthorizeInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const e164 = typeof b.phoneNumber === "string" && isE164(b.phoneNumber) ? b.phoneNumber : null;
  if (!e164) throw new PhoneError(400, "invalid_phone", "Numéro de téléphone invalide : saisissez-le avec son indicatif.");
  if (!allowedCountryOf(e164)) {
    throw new PhoneError(400, "country_not_allowed", "Les SMS ne sont pas disponibles pour ce pays. Contactez-nous pour réserver.");
  }
  if (typeof b.deviceId !== "string" || !DEVICE_ID_RE.test(b.deviceId)) {
    throw new PhoneError(400, "invalid_request", "Requête invalide.");
  }
  return { phoneNumber: e164, deviceId: b.deviceId };
}

// Envois conservés dans la fenêtre d'un jour ; secondes à attendre avant que le plus ancien envoi sorte d'une fenêtre.
const recent = (sends: unknown, now: number): number[] =>
  (Array.isArray(sends) ? sends : []).filter((s): s is number => typeof s === "number" && now - s < DAY_MS).sort((a, b) => a - b);

function waitFor(sends: number[], windowMs: number, max: number, now: number): number {
  const inWindow = sends.filter((s) => now - s < windowMs);
  if (inWindow.length < max) return 0;
  const blocking = inWindow[inWindow.length - max];
  return Math.max(1, Math.ceil((blocking + windowMs - now) / 1000));
}

export type AuthorizeResult = { alreadyVerified: true } | { alreadyVerified: false; resendAfterSeconds: number };

/**
 * Autorise (et compte) l'envoi d'un SMS. Un numéro déjà vérifié pour ce compte n'est pas recompté.
 * Plafonds (code d'erreur 429 : `resend_too_soon`, `number_hourly_limit`, `number_daily_limit`, `device_daily_limit`,
 * `account_daily_limit`) : voir les constantes. Aucun SMS n'est envoyé par le serveur : l'autorisation n'est qu'un
 * contrôle ; le plafond réel est donc aussi tenu par Firebase (quota, régions SMS) et par l'attestation de l'appli.
 */
export async function authorizeSend(uid: string, input: AuthorizeInput, now: number = Date.now()): Promise<AuthorizeResult> {
  const db = getAdminFirestore();
  const userSnap = await db.collection("users").doc(uid).get();
  if (userSnap.exists && isPhoneVerifiedProfile(userSnap.data()) && userSnap.get("phoneVerifiedNumber") === input.phoneNumber) {
    return { alreadyVerified: true };
  }
  const nHash = numberHash(input.phoneNumber);
  const col = db.collection(PHONE_SEND_LIMITS);
  const numberRef = col.doc(`n_${nHash}`);
  const deviceRef = col.doc(`d_${deviceHash(input.deviceId)}`);
  const accountRef = col.doc(`u_${uid}`);
  await db.runTransaction(async (tx) => {
    const [nSnap, dSnap, aSnap] = await Promise.all([tx.get(numberRef), tx.get(deviceRef), tx.get(accountRef)]);
    const nSends = recent(nSnap.get("sends"), now);
    const dSends = recent(dSnap.get("sends"), now);
    const aSends = recent(aSnap.get("sends"), now);
    const last = nSends.length ? nSends[nSends.length - 1] : null;
    if (last !== null && now - last < RESEND_DELAY_SECONDS * 1000) {
      throw new PhoneError(429, "resend_too_soon", "Patientez avant de redemander un code.", Math.max(1, Math.ceil((last + RESEND_DELAY_SECONDS * 1000 - now) / 1000)));
    }
    const hourly = waitFor(nSends, HOUR_MS, MAX_SENDS_PER_NUMBER_PER_HOUR, now);
    if (hourly) throw new PhoneError(429, "number_hourly_limit", "Trop de codes demandés pour ce numéro. Réessayez plus tard.", hourly);
    const daily = waitFor(nSends, DAY_MS, MAX_SENDS_PER_NUMBER_PER_DAY, now);
    if (daily) throw new PhoneError(429, "number_daily_limit", "Trop de codes demandés pour ce numéro aujourd'hui. Réessayez demain.", daily);
    const device = waitFor(dSends, DAY_MS, MAX_SENDS_PER_DEVICE_PER_DAY, now);
    if (device) throw new PhoneError(429, "device_daily_limit", "Trop de codes demandés depuis cet appareil aujourd'hui. Réessayez demain.", device);
    const account = waitFor(aSends, DAY_MS, MAX_SENDS_PER_ACCOUNT_PER_DAY, now);
    if (account) throw new PhoneError(429, "account_daily_limit", "Trop de codes demandés pour ce compte aujourd'hui. Réessayez demain.", account);
    const expiresAt = Timestamp.fromMillis(now + DAY_MS);
    tx.set(numberRef, { sends: [...nSends, now], expiresAt });
    tx.set(deviceRef, { sends: [...dSends, now], expiresAt });
    const prevNumbers = (aSnap.get("numbers") ?? {}) as Record<string, unknown>;
    const numbers: Record<string, number> = {};
    for (const [k, v] of Object.entries(prevNumbers)) if (typeof v === "number" && now - v < DAY_MS) numbers[k] = v;
    numbers[nHash] = now;
    tx.set(accountRef, { sends: [...aSends, now], numbers, expiresAt });
  });
  return { alreadyVerified: false, resendAfterSeconds: RESEND_DELAY_SECONDS };
}

/** Un téléphone est « vérifié » si `phoneVerified` est vrai ET si le numéro vérifié est encore celui du profil. */
export function isPhoneVerifiedProfile(data: FirebaseFirestore.DocumentData | undefined): boolean {
  if (!data || data.phoneVerified !== true) return false;
  const verified = data.phoneVerifiedNumber;
  return isE164(verified) && toE164(data.phoneNumber) === verified;
}

// --- Identité --------------------------------------------------------------------------------------------------

export interface PhoneAuthContext {
  uid: string;
  /** `phone_number` du jeton (E.164), présent seulement si un numéro est rattaché au compte Firebase. */
  tokenPhone: string | null;
}

const TECHNICAL = new Set(["auth/internal-error", "auth/network-request-failed", "auth/insufficient-permission", "auth/service-unavailable", "auth/quota-exceeded"]);

/** Jeton Firebase (révocation contrôlée) + exclusion des comptes admin / chauffeur (D-003, D-030). */
export async function requirePhoneClient(request: Request): Promise<PhoneAuthContext> {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) throw new AdminAuthError("Token manquant", 401);
  const token = header.substring(7).trim();
  if (!token) throw new AdminAuthError("Token vide", 401);
  let decoded;
  try {
    decoded = await getAdminAuth().verifyIdToken(token, true);
  } catch (e) {
    const code = typeof (e as { code?: unknown })?.code === "string" ? (e as { code: string }).code : "";
    if (code.startsWith("auth/") && !TECHNICAL.has(code)) throw new AdminAuthError("Token invalide ou expiré", 401);
    console.error("[phone] vérification du jeton impossible:", code || "erreur technique");
    throw new AdminAuthError("Service momentanément indisponible", 503);
  }
  const db = getAdminFirestore();
  const [userSnap, driverSnap] = await Promise.all([db.collection("users").doc(decoded.uid).get(), db.collection("drivers").doc(decoded.uid).get()]);
  const isAdmin = userSnap.exists && userSnap.get("isAdmin") !== undefined && userSnap.get("isAdmin") !== null && userSnap.get("isAdmin") !== false;
  const driverStatus = driverSnap.exists ? driverSnap.get("status") : undefined;
  const driverBlocks = driverSnap.exists && driverStatus !== "rejected" && driverStatus !== "deleted";
  if (isAdmin || driverBlocks) throw new PhoneError(403, "not_client", "Ce compte n'est pas un compte client.");
  const phone = (decoded as { phone_number?: unknown }).phone_number;
  return { uid: decoded.uid, tokenPhone: typeof phone === "string" && isE164(phone) ? phone : null };
}

// --- Confirmation ------------------------------------------------------------------------------------------------

/**
 * Écrit `phoneVerified` pour le numéro du jeton. Conditions : numéro dans le jeton, pays autorisé, envoi autorisé
 * dans les dernières 24 h pour ce compte et ce numéro, profil `users/{uid}` existant. Un autre profil qui portait ce
 * numéro comme « vérifié » le perd (un numéro = un compte).
 */
export async function confirmVerifiedPhone(ctx: PhoneAuthContext, now: number = Date.now()): Promise<{ phoneNumber: string }> {
  const e164 = ctx.tokenPhone;
  if (!e164) throw new PhoneError(400, "phone_not_verified", "Aucun numéro vérifié sur ce compte. Recommencez la vérification.");
  if (!allowedCountryOf(e164)) throw new PhoneError(400, "country_not_allowed", "Les SMS ne sont pas disponibles pour ce pays.");
  const db = getAdminFirestore();
  const accountSnap = await db.collection(PHONE_SEND_LIMITS).doc(`u_${ctx.uid}`).get();
  const at = (accountSnap.get("numbers") ?? {})[numberHash(e164)];
  if (typeof at !== "number" || now - at >= DAY_MS) {
    throw new PhoneError(403, "not_authorized", "Vérification non autorisée. Recommencez en demandant un nouveau code.");
  }
  const userRef = db.collection("users").doc(ctx.uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new PhoneError(409, "profile_required", "Complétez d'abord votre profil.");
    tx.update(userRef, {
      phoneNumber: e164,
      phoneVerified: true,
      phoneVerifiedNumber: e164,
      phoneVerifiedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  // Un numéro = un compte : l'ancien porteur (numéro libéré côté Firebase Authentication) perd la vérification.
  const others = await db.collection("users").where("phoneVerifiedNumber", "==", e164).get();
  const batch = db.batch();
  let n = 0;
  for (const doc of others.docs) {
    if (doc.id === ctx.uid) continue;
    batch.update(doc.ref, { phoneVerified: false, updatedAt: FieldValue.serverTimestamp() });
    n += 1;
  }
  if (n > 0) await batch.commit();
  return { phoneNumber: e164 };
}
