import { createHash, randomBytes } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";

// Appareils de notification (lot 2.3, M2c). Collections RÉSERVÉES AU SERVEUR (aucune
// règle d'ouverture : refus par défaut) :
// - pushDevices/{uid}/devices/{empreinte du jeton} : appareils d'un compte ;
// - pushTokens/{empreinte} -> { uid } : un jeton n'appartient qu'à un compte ;
// - pushEvents/{clé} : anti-doublon des envois ; pushReceipts/{ticket} : accusés d'Expo à relever ;
// - pushChallenges/{sha256(défi)} : défis de preuve de possession d'un jeton (lot 2.5, D-022) ;
// - pushVerifyAttempts/{uid} : compteur horaire des essais de /api/push/verify.

export const PUSH_DEVICES = "pushDevices";
export const PUSH_TOKENS = "pushTokens";
export const PUSH_EVENTS = "pushEvents";
export const PUSH_RECEIPTS = "pushReceipts";
export const PUSH_CHALLENGES = "pushChallenges";
export const PUSH_VERIFY_ATTEMPTS = "pushVerifyAttempts";
export const MAX_DEVICES_PER_ACCOUNT = 10;
export const CHALLENGE_TTL_MS = 10 * 60 * 1000;
export const CHALLENGES_PER_ACCOUNT_PER_HOUR = 5;
export const CHALLENGES_PER_TOKEN_PER_HOUR = 10;
export const CHALLENGES_PER_TOKEN_PER_DAY = 20;
export const CHALLENGES_PER_PREVIOUS_OWNER_PER_DAY = 5;
export const CHALLENGE_MIN_GAP_PER_TOKEN_MS = 2 * 60 * 1000;
export const VERIFY_ATTEMPTS_PER_HOUR = 20;
const HOUR_MS = 60 * 60 * 1000;
// Durée de conservation d'un défi : la plus longue fenêtre de plafond (le plafond quotidien).
export const CHALLENGE_RETENTION_MS = 24 * HOUR_MS;

export class PushRegistrationError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "PushRegistrationError";
  }
}

export type PushApp = "chauffeur" | "client";
export type PushPlatform = "ios" | "android";

export interface PushRegistration {
  token: string;
  platform: PushPlatform;
  app: PushApp;
}

const TOKEN_RE = /^Expo(?:nent)?PushToken\[[A-Za-z0-9_-]{8,100}\]$/;

export const isExpoPushToken = (v: unknown): v is string => typeof v === "string" && TOKEN_RE.test(v);

export const tokenHash = (token: string): string => createHash("sha256").update(token).digest("hex");

// Corps de requête -> enregistrement validé (tout autre champ est ignoré), ou null.
export function parseRegistration(body: unknown): PushRegistration | null {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!isExpoPushToken(b.token)) return null;
  if (b.platform !== "ios" && b.platform !== "android") return null;
  if (b.app !== "chauffeur" && b.app !== "client") return null;
  return { token: b.token, platform: b.platform, app: b.app };
}

const devicesOf = (uid: string) => getAdminFirestore().collection(PUSH_DEVICES).doc(uid).collection("devices");

export type RegistrationOutcome = "registered" | "needs_verification";

// Enregistre (ou rafraîchit) un appareil pour `uid`, dans la transaction `tx`. Un jeton libre
// ou déjà au compte est enregistré ; un jeton détenu par un autre compte n'est réattribué que
// si `verified` (preuve de possession faite, lot 2.5), sinon rien n'est écrit. Le plus ancien
// appareil du compte est retiré au-delà de MAX_DEVICES_PER_ACCOUNT.
async function applyRegistration(
  tx: FirebaseFirestore.Transaction,
  uid: string,
  reg: PushRegistration,
  verified: boolean
): Promise<RegistrationOutcome> {
  const db = getAdminFirestore();
  const hash = tokenHash(reg.token);
  const tokenRef = db.collection(PUSH_TOKENS).doc(hash);
  const deviceRef = devicesOf(uid).doc(hash);
  const [tokenSnap, deviceSnap, allDevices, userSnap] = await Promise.all([
    tx.get(tokenRef),
    tx.get(deviceRef),
    tx.get(devicesOf(uid)),
    tx.get(db.collection("users").doc(uid)),
  ]);
  // Suppression de compte en cours (pseudonyme posé, pas d'échec enregistré) : aucun nouvel appareil.
  const user = userSnap.data();
  if (user?.deletionPseudonym && !user.deletionFailedAt) {
    throw new PushRegistrationError(409, "ACCOUNT_DELETING", "Suppression du compte en cours : l'appareil ne peut pas être enregistré.");
  }
  const now = Timestamp.now();
  const previousOwner = tokenSnap.data()?.uid;
  if (typeof previousOwner === "string" && previousOwner !== uid) {
    if (!verified) return "needs_verification";
    tx.delete(devicesOf(previousOwner).doc(hash));
    // Traçabilité d'un jeton qui change de compte (empreinte seulement, jamais le jeton).
    tx.set(db.collection("auditLogs").doc(), {
      actorUid: uid,
      actorRole: "user",
      action: "push.token_reassigned",
      previousOwner,
      newOwner: uid,
      tokenHash: hash,
      verified: true,
      at: now,
    });
  }
  if (deviceSnap.exists) {
    tx.update(deviceRef, { platform: reg.platform, app: reg.app, lastSeenAt: now });
  } else {
    const others = allDevices.docs
      .filter((d) => d.id !== hash)
      .sort((a, b) => (a.data().createdAt?.toMillis?.() ?? 0) - (b.data().createdAt?.toMillis?.() ?? 0));
    for (const old of others.slice(0, Math.max(0, others.length - (MAX_DEVICES_PER_ACCOUNT - 1)))) {
      tx.delete(old.ref);
      tx.delete(db.collection(PUSH_TOKENS).doc(old.id));
    }
    tx.set(deviceRef, { token: reg.token, platform: reg.platform, app: reg.app, createdAt: now, lastSeenAt: now });
  }
  // `previousOwner` : dernier compte à avoir perdu ce jeton par preuve, jamais bloqué par le plafond par jeton.
  const carried = previousOwner !== uid && typeof previousOwner === "string" ? previousOwner : tokenSnap.data()?.previousOwner;
  tx.set(tokenRef, { uid, updatedAt: now, ...(typeof carried === "string" ? { previousOwner: carried } : {}) });
  return "registered";
}

export async function registerDevice(uid: string, reg: PushRegistration): Promise<RegistrationOutcome> {
  return getAdminFirestore().runTransaction((tx) => applyRegistration(tx, uid, reg, false));
}

export type ChallengeOutcome = { status: "created"; challenge: string } | { status: "active" } | { status: "limited" };

// Crée le défi de preuve de possession d'un jeton détenu par un autre compte. Le défi (32 octets
// aléatoires) n'est jamais stocké : seule son empreinte sert d'identifiant. Plafonds : un défi
// actif par (jeton, compte), 5 par heure et par compte ; par jeton : 2 minutes entre deux défis,
// 10 par heure, 20 par jour. Ces plafonds par jeton ne s'appliquent pas à la première demande d'un
// compte pour ce jeton sur 24 h (le vrai détenteur du téléphone n'est jamais bloqué par d'autres
// comptes ; inonder le téléphone coûte un compte par notification), ni au dernier propriétaire
// perdu du jeton, qui a son propre plafond de 5 par jour sur ce jeton.
export async function createChallenge(uid: string, reg: PushRegistration): Promise<ChallengeOutcome> {
  const db = getAdminFirestore();
  const hash = tokenHash(reg.token);
  const challenge = randomBytes(32).toString("base64url");
  return db.runTransaction(async (tx): Promise<ChallengeOutcome> => {
    const [byUid, byToken, tokenSnap, userSnap] = await Promise.all([
      tx.get(db.collection(PUSH_CHALLENGES).where("uid", "==", uid)),
      tx.get(db.collection(PUSH_CHALLENGES).where("tokenHash", "==", hash)),
      tx.get(db.collection(PUSH_TOKENS).doc(hash)),
      tx.get(db.collection("users").doc(uid)),
    ]);
    const user = userSnap.data();
    if (user?.deletionPseudonym && !user.deletionFailedAt) {
      throw new PushRegistrationError(409, "ACCOUNT_DELETING", "Suppression du compte en cours : l'appareil ne peut pas être enregistré.");
    }
    const nowMs = Date.now();
    const millis = (d: FirebaseFirestore.QueryDocumentSnapshot, f: string): number => d.data()[f]?.toMillis?.() ?? 0;
    if (byUid.docs.some((d) => d.data().tokenHash === hash && millis(d, "expiresAt") > nowMs)) return { status: "active" };
    const since = (docs: FirebaseFirestore.QueryDocumentSnapshot[], windowMs: number) =>
      docs.filter((d) => millis(d, "createdAt") > nowMs - windowMs).length;
    if (since(byUid.docs, HOUR_MS) >= CHALLENGES_PER_ACCOUNT_PER_HOUR) return { status: "limited" };
    const ownForToken = byUid.docs.filter((d) => d.data().tokenHash === hash);
    if (since(ownForToken, CHALLENGE_RETENTION_MS) > 0) {
      if (tokenSnap.data()?.previousOwner === uid) {
        if (since(ownForToken, CHALLENGE_RETENTION_MS) >= CHALLENGES_PER_PREVIOUS_OWNER_PER_DAY) return { status: "limited" };
      } else if (
        since(byToken.docs, CHALLENGE_MIN_GAP_PER_TOKEN_MS) > 0 ||
        since(byToken.docs, HOUR_MS) >= CHALLENGES_PER_TOKEN_PER_HOUR ||
        since(byToken.docs, CHALLENGE_RETENTION_MS) >= CHALLENGES_PER_TOKEN_PER_DAY
      ) {
        return { status: "limited" };
      }
    }
    tx.set(db.collection(PUSH_CHALLENGES).doc(tokenHash(challenge)), {
      uid,
      tokenHash: hash,
      token: reg.token,
      platform: reg.platform,
      app: reg.app,
      createdAt: Timestamp.fromMillis(nowMs),
      expiresAt: Timestamp.fromMillis(nowMs + CHALLENGE_TTL_MS),
    });
    return { status: "created", challenge };
  });
}

// Plafond des essais de /api/push/verify : 20 par heure et par compte. Retourne false au-delà.
export async function allowVerifyAttempt(uid: string): Promise<boolean> {
  const db = getAdminFirestore();
  const ref = db.collection(PUSH_VERIFY_ATTEMPTS).doc(uid);
  return db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    const nowMs = Date.now();
    if (!data || !(data.windowStart?.toMillis?.() > nowMs - HOUR_MS)) {
      tx.set(ref, { windowStart: Timestamp.fromMillis(nowMs), count: 1 });
      return true;
    }
    if (data.count >= VERIFY_ATTEMPTS_PER_HOUR) return false;
    tx.update(ref, { count: data.count + 1 });
    return true;
  });
}

// Preuve de possession : le défi doit exister, appartenir à l'appelant pour ce jeton et ne pas
// être expiré ; il est supprimé à la première utilisation réussie. Retourne false (sans rien
// changer) dans tous les autres cas.
export async function verifyChallenge(uid: string, token: string, challenge: string): Promise<boolean> {
  const db = getAdminFirestore();
  const challengeRef = db.collection(PUSH_CHALLENGES).doc(tokenHash(challenge));
  return db.runTransaction(async (tx) => {
    const data = (await tx.get(challengeRef)).data();
    if (!data || data.uid !== uid || data.tokenHash !== tokenHash(token) || !(data.expiresAt?.toMillis?.() > Date.now())) return false;
    const reg: PushRegistration = { token: data.token, platform: data.platform, app: data.app };
    if (!isExpoPushToken(reg.token) || tokenHash(reg.token) !== data.tokenHash) return false;
    await applyRegistration(tx, uid, reg, true);
    tx.delete(challengeRef);
    return true;
  });
}

// Désinscription : ne touche que les appareils du compte appelant.
export async function unregisterDevice(uid: string, token: string): Promise<void> {
  const db = getAdminFirestore();
  const hash = tokenHash(token);
  const tokenRef = db.collection(PUSH_TOKENS).doc(hash);
  await db.runTransaction(async (tx) => {
    const tokenSnap = await tx.get(tokenRef);
    tx.delete(devicesOf(uid).doc(hash));
    if (tokenSnap.data()?.uid === uid) tx.delete(tokenRef);
  });
}

// Jeton refusé par Expo (DeviceNotRegistered) : retiré du compte qui le portait.
export async function removeTokenByHash(hash: string): Promise<void> {
  const db = getAdminFirestore();
  const tokenRef = db.collection(PUSH_TOKENS).doc(hash);
  const owner = (await tokenRef.get()).data()?.uid;
  const batch = db.batch();
  if (typeof owner === "string") batch.delete(devicesOf(owner).doc(hash));
  batch.delete(tokenRef);
  await batch.commit();
}

// Suppression de compte : tous les appareils du compte et leurs entrées d'index.
export async function deletePushDataForUid(uid: string): Promise<void> {
  const db = getAdminFirestore();
  const snap = await devicesOf(uid).get();
  for (let i = 0; i < snap.docs.length; i += 200) {
    const batch = db.batch();
    for (const d of snap.docs.slice(i, i + 200)) {
      batch.delete(d.ref);
      const tokenRef = db.collection(PUSH_TOKENS).doc(d.id);
      batch.delete(tokenRef);
    }
    await batch.commit();
  }
  await db.collection(PUSH_DEVICES).doc(uid).delete();
  // Défis du compte : rendus inutilisables (uid retiré, jeton effacé) mais conservés jusqu'à la purge,
  // pour que les plafonds par jeton ne soient pas remis à zéro par une suppression de compte.
  const challenges = await db.collection(PUSH_CHALLENGES).where("uid", "==", uid).get();
  for (let i = 0; i < challenges.docs.length; i += 400) {
    const batch = db.batch();
    for (const d of challenges.docs.slice(i, i + 400)) batch.update(d.ref, { uid: null, token: FieldValue.delete() });
    await batch.commit();
  }
  await db.collection(PUSH_VERIFY_ATTEMPTS).doc(uid).delete();
  const lost = await db.collection(PUSH_TOKENS).where("previousOwner", "==", uid).get();
  for (let i = 0; i < lost.docs.length; i += 400) {
    const batch = db.batch();
    for (const d of lost.docs.slice(i, i + 400)) batch.update(d.ref, { previousOwner: FieldValue.delete() });
    await batch.commit();
  }
  // Index orphelins éventuels (appareil déjà retiré mais index resté) pointant vers ce compte.
  const orphans = await db.collection(PUSH_TOKENS).where("uid", "==", uid).get();
  if (!orphans.empty) {
    const batch = db.batch();
    for (const d of orphans.docs) batch.delete(d.ref);
    await batch.commit();
  }
}

export interface PushTarget {
  uid: string;
  token: string;
  hash: string;
}

// Appareils des comptes donnés pour l'appli demandée.
export async function devicesForUids(uids: string[], app: PushApp): Promise<PushTarget[]> {
  const out: PushTarget[] = [];
  const snaps = await Promise.all([...new Set(uids)].map(async (uid) => ({ uid, snap: await devicesOf(uid).get() })));
  for (const { uid, snap } of snaps) {
    for (const d of snap.docs) {
      const data = d.data();
      if (data.app === app && isExpoPushToken(data.token)) out.push({ uid, token: data.token, hash: d.id });
    }
  }
  return out;
}
