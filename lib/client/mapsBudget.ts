import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { fail } from "@/lib/client/route";
import { getPricingConfig } from "@/lib/client/pricingConfig";

// Plafond GLOBAL journalier des appels Google Maps (D-034, budget 20 €/mois) : un compteur
// Firestore par jour de Paris (`clientMapsUsage/{AAAA-MM-JJ}`, Admin SDK seulement, TTL sur
// `expiresAt`). Consommé AVANT chaque appel sortant (jamais pour une réponse servie par le cache).
// Au-delà du plafond (`settings/pricing` -> maps.dailyCap), 503 `maps_unavailable`.

const dayKey = (nowMs: number): string =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(nowMs));

// Deux plafonds, vérifiés et incrémentés dans la même transaction : global (document unique par jour,
// pas de répartition en plusieurs documents pour l'instant : ~1 écriture/s) et par compte
// (`clientMapsUsage/{jour}_u_{uid}`, 300 par jour par défaut, `maps.perUserDailyCap`).
export async function consumeMapsBudget(kind: "autocomplete" | "details" | "reverse" | "routes", uid: string, nowMs: number = Date.now()): Promise<void> {
  const cfg = (await getPricingConfig(nowMs)).maps;
  const db = getAdminFirestore();
  const day = dayKey(nowMs);
  const ref = db.collection("clientMapsUsage").doc(day);
  const userRef = db.collection("clientMapsUsage").doc(`${day}_u_${uid}`);
  const result = await db.runTransaction(async (tx) => {
    const [snap, userSnap] = await Promise.all([tx.get(ref), tx.get(userRef)]);
    const count = typeof snap.data()?.count === "number" ? (snap.data()!.count as number) : 0;
    const userCount = typeof userSnap.data()?.count === "number" ? (userSnap.data()!.count as number) : 0;
    if (userCount >= cfg.perUserDailyCap) return "user" as const;
    if (count >= cfg.dailyCap) return "global" as const;
    const expiresAt = Timestamp.fromMillis(nowMs + 3 * 86_400_000);
    tx.set(ref, { count: count + 1, [`by_${kind}`]: FieldValue.increment(1), expiresAt }, { merge: true });
    tx.set(userRef, { uid, count: userCount + 1, expiresAt }, { merge: true });
    return "ok" as const;
  });
  if (result === "user") return fail(429, "daily_limit", "Limite quotidienne de recherches d'adresses atteinte pour votre compte. Réessayez demain.");
  if (result === "global") return fail(503, "maps_unavailable", "La recherche d'adresses est momentanément indisponible.");
}
