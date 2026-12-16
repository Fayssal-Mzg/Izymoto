import { createHmac } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { AdminAuthError, getAdminAuth, getAdminFirestore } from "@/lib/firebase/admin-server";
import { isAcceptablePhone } from "@/lib/phone/countries";
import { isE164, toE164 } from "@/lib/phone/e164";

// Vérification du téléphone par SMS (lot M4b2, D-034). Le SMS part de l'appli par Firebase Authentication ; le
// serveur (1) autorise chaque envoi en tenant les plafonds, (2) lit le numéro vérifié dans le JETON Firebase, le
// confirme auprès du compte Firebase, l'écrit dans users/{uid}, puis RETIRE le numéro du compte Firebase : un
// numéro vérifié n'est pas un moyen de connexion, « vérifié » vit seulement dans Firestore (`phoneVerifiedNumber`).
// L'appli n'écrit jamais `phoneVerified` : les règles Firestore ne l'autorisent pas.
//
// Collection RÉSERVÉE AU SERVEUR (aucune règle d'ouverture, refus par défaut), documents à durée de vie de 24 h
// (`expiresAt`), sans numéro ni adresse IP en clair (HMAC-SHA256 avec PHONE_HASH_SECRET) :
// - phoneSendLimits/p_<couple compte+numéro> : envois (ms) pour ce compte et ce numéro ;
// - phoneSendLimits/d_<appareil>, i_<adresse IP> : envois par appareil et par adresse IP ;
// - phoneSendLimits/u_<uid> : envois du compte + `numbers` { empreinte du numéro: ms }, preuve qu'un envoi a été
//   autorisé pour ce compte et ce numéro (effacé à la suppression du compte) ;
// - phoneSendLimits/g_<jour UTC> : nombre global d'autorisations du jour.

export const PHONE_SEND_LIMITS = "phoneSendLimits";
export const MAX_SENDS_PER_NUMBER_PER_HOUR = 3;
export const MAX_SENDS_PER_NUMBER_PER_DAY = 5;
export const MAX_SENDS_PER_DEVICE_PER_DAY = 5;
export const MAX_SENDS_PER_ACCOUNT_PER_DAY = 5;
export const MAX_SENDS_PER_IP_PER_DAY = 10;
/** Plafond global journalier d'autorisations (tous comptes) ; réglable par PHONE_GLOBAL_DAILY_LIMIT. */
export const DEFAULT_GLOBAL_DAILY_LIMIT = 200;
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

// Secret des empreintes. Absent en développement et en test : valeur de test explicite. Absent sur un déploiement
// (Vercel ou NODE_ENV=production) : 503, plutôt que des empreintes sans secret.
const TEST_ONLY_SECRET = "izymoto-test-only-phone-hash-secret";
function hashSecret(): string {
  const secret = process.env.PHONE_HASH_SECRET;
  if (secret && secret.length >= 16) return secret;
  if (process.env.VERCEL || process.env.NODE_ENV === "production") {
    console.error("[phone] PHONE_HASH_SECRET absent ou trop court");
    throw new PhoneError(503, "service_unavailable", "Service momentanément indisponible.");
  }
  return TEST_ONLY_SECRET;
}
const mac = (kind: string, value: string) => createHmac("sha256", hashSecret()).update(`${kind}:${value}`).digest("hex");
export const numberHash = (e164: string) => mac("n", e164);
export const deviceHash = (deviceId: string) => mac("d", deviceId);
export const ipHash = (ip: string) => mac("i", ip);
/** Compteurs par COUPLE compte + numéro : un tiers ne peut pas épuiser le plafond d'un numéro pour son porteur. */
export const pairKey = (uid: string, e164: string) => mac("p", `${uid}:${e164}`);

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;

export interface AuthorizeInput {
  phoneNumber: string; // E.164
  deviceId: string;
  /** Adresse IP de l'appelant (en-tête x-forwarded-for de Vercel), si connue. */
  ip?: string | null;
}

/** Première adresse de x-forwarded-for (posée par Vercel), sinon x-real-ip ; null si absente ou illisible. */
export function clientIp(request: Request): string | null {
  const raw = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "";
  return raw && raw.length <= 64 && /^[0-9A-Fa-f:.]+$/.test(raw) ? raw : null;
}

// Corps de requête -> entrée validée. Format E.164 STRICT (aucun séparateur, un seul compteur par numéro), pays
// autorisé et longueur plausible : sinon PhoneError 400. Tout autre champ est ignoré.
export function parseAuthorizeBody(body: unknown): { phoneNumber: string; deviceId: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const e164 = typeof b.phoneNumber === "string" && isE164(b.phoneNumber) && toE164(b.phoneNumber) === b.phoneNumber ? b.phoneNumber : null;
  if (!e164) throw new PhoneError(400, "invalid_phone", "Numéro de téléphone invalide : saisissez-le avec son indicatif.");
  if (!isAcceptablePhone(e164)) {
    throw new PhoneError(400, "country_not_allowed", "Les SMS ne sont pas disponibles pour ce numéro. Contactez-nous pour réserver.");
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

function globalLimit(): number {
  const n = Number.parseInt(process.env.PHONE_GLOBAL_DAILY_LIMIT ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_GLOBAL_DAILY_LIMIT;
}

export type AuthorizeResult = { alreadyVerified: true } | { alreadyVerified: false; resendAfterSeconds: number };

/**
 * Autorise (et compte) l'envoi d'un SMS. Un numéro déjà vérifié pour ce compte n'est pas recompté.
 * Plafonds (429, `code`) : `resend_too_soon` (60 s), `number_hourly_limit` et `number_daily_limit` (par couple compte +
 * numéro), `device_daily_limit`, `account_daily_limit`, `ip_daily_limit`, `global_daily_limit` (tous comptes). Aucun
 * SMS n'est envoyé par le serveur : l'autorisation n'est qu'un contrôle ; le plafond réel est aussi tenu par Firebase
 * (quota, régions SMS, attestation de l'appli) : voir mobile/README.md.
 */
export async function authorizeSend(uid: string, input: AuthorizeInput, now: number = Date.now()): Promise<AuthorizeResult> {
  const db = getAdminFirestore();
  // Secret contrôlé avant toute lecture : 503 sans effet de bord s'il manque.
  const nHash = numberHash(input.phoneNumber);
  const userSnap = await db.collection("users").doc(uid).get();
  if (userSnap.exists && isPhoneVerifiedProfile(userSnap.data()) && userSnap.get("phoneVerifiedNumber") === input.phoneNumber) {
    return { alreadyVerified: true };
  }
  const col = db.collection(PHONE_SEND_LIMITS);
  const pairRef = col.doc(`p_${pairKey(uid, input.phoneNumber)}`);
  const deviceRef = col.doc(`d_${deviceHash(input.deviceId)}`);
  const accountRef = col.doc(`u_${uid}`);
  const ipRef = input.ip ? col.doc(`i_${ipHash(input.ip)}`) : null;
  const day = new Date(now).toISOString().slice(0, 10);
  const globalRef = col.doc(`g_${day}`);
  // Plafond global : lu AVANT la transaction et incrémenté APRÈS (document unique partagé par tous les envois : le
  // mettre dans la transaction ferait échouer les autorisations simultanées). Il est donc approximatif de quelques
  // unités sous forte concurrence ; les plafonds par compte, appareil, adresse et couple restent exacts.
  const globalSnap = await globalRef.get();
  const globalCount = typeof globalSnap.get("count") === "number" ? (globalSnap.get("count") as number) : 0;
  if (globalCount >= globalLimit()) {
    // Au-delà du seuil : alerte (une par jour) ; on ne coupe que les comptes créés depuis moins de 24 h
    // (un compte récent est le profil d'un abus ; les clients établis gardent le service).
    if (globalSnap.get("alertedAt") === undefined) {
      console.warn(JSON.stringify({ event: "phone_global_daily_limit_reached", severity: "WARNING", day, count: globalCount, limit: globalLimit() }));
      await globalRef.set({ alertedAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => undefined);
    }
    let createdAt = NaN;
    try {
      createdAt = Date.parse((await getAdminAuth().getUser(uid)).metadata.creationTime);
    } catch {
      createdAt = now; // compte illisible : traité comme récent (prudence)
    }
    if (!Number.isFinite(createdAt) || now - createdAt < DAY_MS) {
      const d = new Date(now);
      const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
      throw new PhoneError(429, "global_daily_limit", "La vérification par SMS est très sollicitée. Réessayez demain.", Math.max(1, Math.ceil((midnight - now) / 1000)));
    }
  }
  await db.runTransaction(async (tx) => {
    const [pSnap, dSnap, aSnap, iSnap] = await Promise.all([
      tx.get(pairRef),
      tx.get(deviceRef),
      tx.get(accountRef),
      ipRef ? tx.get(ipRef) : Promise.resolve(null),
    ]);
    const pSends = recent(pSnap.get("sends"), now);
    const dSends = recent(dSnap.get("sends"), now);
    const aSends = recent(aSnap.get("sends"), now);
    const iSends = recent(iSnap?.get("sends"), now);
    const last = pSends.length ? pSends[pSends.length - 1] : null;
    if (last !== null && now - last < RESEND_DELAY_SECONDS * 1000) {
      throw new PhoneError(429, "resend_too_soon", "Patientez avant de redemander un code.", Math.max(1, Math.ceil((last + RESEND_DELAY_SECONDS * 1000 - now) / 1000)));
    }
    const hourly = waitFor(pSends, HOUR_MS, MAX_SENDS_PER_NUMBER_PER_HOUR, now);
    if (hourly) throw new PhoneError(429, "number_hourly_limit", "Trop de codes demandés pour ce numéro. Réessayez plus tard.", hourly);
    const daily = waitFor(pSends, DAY_MS, MAX_SENDS_PER_NUMBER_PER_DAY, now);
    if (daily) throw new PhoneError(429, "number_daily_limit", "Trop de codes demandés pour ce numéro aujourd'hui. Réessayez demain.", daily);
    const device = waitFor(dSends, DAY_MS, MAX_SENDS_PER_DEVICE_PER_DAY, now);
    if (device) throw new PhoneError(429, "device_daily_limit", "Trop de codes demandés depuis cet appareil aujourd'hui. Réessayez demain.", device);
    const account = waitFor(aSends, DAY_MS, MAX_SENDS_PER_ACCOUNT_PER_DAY, now);
    if (account) throw new PhoneError(429, "account_daily_limit", "Trop de codes demandés pour ce compte aujourd'hui. Réessayez demain.", account);
    const ip = waitFor(iSends, DAY_MS, MAX_SENDS_PER_IP_PER_DAY, now);
    if (ip) throw new PhoneError(429, "ip_daily_limit", "Trop de codes demandés depuis ce réseau aujourd'hui. Réessayez demain.", ip);
    const expiresAt = Timestamp.fromMillis(now + DAY_MS);
    tx.set(pairRef, { sends: [...pSends, now], expiresAt });
    tx.set(deviceRef, { sends: [...dSends, now], expiresAt });
    if (ipRef) tx.set(ipRef, { sends: [...iSends, now], expiresAt });
    const prevNumbers = aSnap.get("numbers");
    const numbers: Record<string, number> = {};
    if (prevNumbers && typeof prevNumbers === "object") {
      for (const [k, v] of Object.entries(prevNumbers as Record<string, unknown>)) if (typeof v === "number" && now - v < DAY_MS) numbers[k] = v;
    }
    numbers[nHash] = now;
    tx.set(accountRef, { sends: [...aSends, now], numbers, expiresAt });
  });
  await globalRef
    .set({ count: FieldValue.increment(1), expiresAt: Timestamp.fromMillis(now + 2 * DAY_MS) }, { merge: true })
    .catch((e) => console.error("[phone] compteur global non mis à jour:", (e as { code?: unknown })?.code));
  return { alreadyVerified: false, resendAfterSeconds: RESEND_DELAY_SECONDS };
}

/** Efface les données SMS d'un compte supprimé (autorisations `u_<uid>`) ; les autres compteurs expirent en 24 h. */
export async function deletePhoneDataForUid(uid: string): Promise<void> {
  await getAdminFirestore().collection(PHONE_SEND_LIMITS).doc(`u_${uid}`).delete();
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

// Retire le numéro du compte Firebase Authentication : il ne sert qu'à prouver la possession, jamais à se connecter.
// Un échec est remonté (le profil est déjà écrit : un nouvel appel de /confirm relance le retrait).
async function detachPhoneFromAuth(uid: string): Promise<void> {
  try {
    await getAdminAuth().updateUser(uid, { phoneNumber: null });
  } catch (e) {
    if ((e as { code?: string })?.code === "auth/user-not-found") return;
    console.error("[phone] retrait du numéro du compte Firebase impossible:", (e as { code?: string })?.code ?? "erreur");
    throw e;
  }
}

/**
 * Écrit `phoneVerified` pour le numéro du jeton, puis retire le numéro du compte Firebase. Conditions : numéro dans
 * le jeton ET encore rattaché au compte (relu côté Firebase : un jeton périmé ne rejoue rien), pays autorisé, envoi
 * autorisé dans les dernières 24 h pour ce compte et ce numéro, profil `users/{uid}` existant. Un autre profil qui
 * portait ce numéro comme « vérifié » le perd (un numéro vérifié n'appartient qu'à un compte). Déjà vérifié pour ce
 * numéro : réponse OK sans réécriture (le retrait du compte Firebase est relancé).
 */
export async function confirmVerifiedPhone(ctx: PhoneAuthContext, now: number = Date.now()): Promise<{ phoneNumber: string }> {
  try {
    return await confirmInner(ctx, now);
  } finally {
    // Quel que soit le résultat (succès, refus, erreur) : jamais de compte connectable par SMS.
    await detachResidualPhone(ctx.uid);
  }
}

// Retire tout numéro encore présent sur le compte Firebase ; ne masque jamais le résultat de /confirm.
async function detachResidualPhone(uid: string): Promise<void> {
  try {
    const record = await getAdminAuth().getUser(uid);
    if (record.phoneNumber) await detachPhoneFromAuth(uid);
  } catch (e) {
    console.error("[phone] retrait résiduel impossible:", (e as { code?: string })?.code ?? "erreur");
  }
}

async function confirmInner(ctx: PhoneAuthContext, now: number): Promise<{ phoneNumber: string }> {
  const db = getAdminFirestore();
  const userRef = db.collection("users").doc(ctx.uid);
  const current = await userRef.get();
  // Déjà vérifié : OK avant tout autre contrôle (jeton sans numéro, ancien jeton…).
  if (current.exists && isPhoneVerifiedProfile(current.data())) {
    const verified = current.get("phoneVerifiedNumber") as string;
    if (!ctx.tokenPhone || ctx.tokenPhone === verified) return { phoneNumber: verified };
  }
  const e164 = ctx.tokenPhone;
  if (!e164) throw new PhoneError(400, "phone_not_verified", "Aucun numéro vérifié sur ce compte. Recommencez la vérification.");
  if (!isAcceptablePhone(e164)) throw new PhoneError(400, "country_not_allowed", "Les SMS ne sont pas disponibles pour ce numéro.");
  // Anti-rejeu : le numéro doit encore être celui du compte Firebase (un ancien jeton garde `phone_number` jusqu'à 1 h).
  let record;
  try {
    record = await getAdminAuth().getUser(ctx.uid);
  } catch (e) {
    if ((e as { code?: string })?.code === "auth/user-not-found") throw new AdminAuthError("Token invalide ou expiré", 401);
    throw e;
  }
  if (record.phoneNumber !== e164) throw new PhoneError(400, "phone_not_verified", "Ce numéro n'est plus rattaché à votre compte. Recommencez la vérification.");
  const accountSnap = await db.collection(PHONE_SEND_LIMITS).doc(`u_${ctx.uid}`).get();
  const numbers = accountSnap.get("numbers");
  const at = numbers && typeof numbers === "object" ? (numbers as Record<string, unknown>)[numberHash(e164)] : undefined;
  if (typeof at !== "number" || now - at >= DAY_MS) {
    throw new PhoneError(403, "not_authorized", "Vérification non autorisée. Recommencez en demandant un nouveau code.");
  }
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
  // Un numéro vérifié n'appartient qu'à un compte : l'ancien porteur perd la vérification.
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
