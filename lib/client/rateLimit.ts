import { Timestamp } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";

// Limites de débit par compte (lot M4a). Fenêtre fixe d'une minute.
// - consumeRate : compteur Firestore (`clientRateLimits/{uid}_{bucket}_{fenêtre}`, Admin SDK
//   seulement), valable d'une instance serverless à l'autre. `expiresAt` permet une politique TTL.
// - consumeRateMemory : compteur local à l'instance, pour la saisie d'adresse (une écriture par
//   frappe serait disproportionnée) ; limite approximative, suffisante contre un emballement.
// Renvoie null si la requête passe, sinon le nombre de secondes à attendre.

const WINDOW_MS = 60_000;

export async function consumeRate(uid: string, bucket: string, max: number, nowMs: number = Date.now()): Promise<number | null> {
  const windowStart = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
  const ref = getAdminFirestore().collection("clientRateLimits").doc(`${uid}_${bucket}_${windowStart}`);
  const retry = Math.max(1, Math.ceil((windowStart + WINDOW_MS - nowMs) / 1000));
  return getAdminFirestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const count = typeof snap.data()?.count === "number" ? (snap.data()!.count as number) : 0;
    if (count >= max) return retry;
    tx.set(ref, { uid, bucket, count: count + 1, expiresAt: Timestamp.fromMillis(windowStart + 2 * WINDOW_MS) });
    return null;
  });
}

const memory = new Map<string, number[]>();

export function consumeRateMemory(uid: string, bucket: string, max: number, nowMs: number = Date.now()): number | null {
  const key = `${uid}:${bucket}`;
  const recent = (memory.get(key) ?? []).filter((t) => nowMs - t < WINDOW_MS);
  if (recent.length >= max) {
    memory.set(key, recent);
    return Math.max(1, Math.ceil((recent[0] + WINDOW_MS - nowMs) / 1000));
  }
  recent.push(nowMs);
  memory.set(key, recent);
  if (memory.size > 5000) for (const [k, v] of memory) if (v.every((t) => nowMs - t >= WINDOW_MS)) memory.delete(k);
  return null;
}

export function resetRateMemoryForTests(): void {
  if (process.env.NODE_ENV !== "test") throw new Error("Réservé aux tests.");
  memory.clear();
}
