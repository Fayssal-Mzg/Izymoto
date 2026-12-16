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

export async function consumeMapsBudget(kind: "autocomplete" | "details" | "reverse" | "routes", nowMs: number = Date.now()): Promise<void> {
  const cap = (await getPricingConfig(nowMs)).maps.dailyCap;
  const db = getAdminFirestore();
  const ref = db.collection("clientMapsUsage").doc(dayKey(nowMs));
  const allowed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const count = typeof snap.data()?.count === "number" ? (snap.data()!.count as number) : 0;
    if (count >= cap) return false;
    tx.set(ref, { count: count + 1, [`by_${kind}`]: FieldValue.increment(1), expiresAt: Timestamp.fromMillis(nowMs + 3 * 86_400_000) }, { merge: true });
    return true;
  });
  if (!allowed) return fail(503, "maps_unavailable", "La recherche d'adresses est momentanément indisponible.");
}
