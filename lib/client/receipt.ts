import type { DocumentData } from "firebase-admin/firestore";
import { stripe } from "@/lib/stripe-server";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { fail } from "@/lib/client/route";
import { clientStatusOf, ownBooking, paymentStateOf } from "@/lib/client/rides";
import { asTimestamp } from "@/lib/rides/pool";

// Reçu d'une course (lot M4f, D-032 : un reçu, pas une facture). Seulement pour SA course, terminée et payée, ou
// annulée avec des frais encaissés. Aucune donnée du chauffeur au-delà du prénom ; aucun identifiant de paiement.

export const RECEIPT_ISSUER = { name: "Izymoto", address: "25 Rue de Ponthieu, 75008 Paris", email: "contact@izymoto.com" } as const;

export interface ReceiptPaymentMethod {
  kind: "card" | "wallet" | "company" | "unknown";
  brand: string | null;
  last4: string | null;
}

export interface Receipt {
  rideId: string;
  reservationId: string;
  kind: "ride" | "cancellation_fee";
  date: string | null;
  depart: string;
  arrivee: string;
  amountCents: number;
  currency: "EUR";
  paymentMethod: ReceiptPaymentMethod;
  driverFirstName: string | null;
  issuer: typeof RECEIPT_ISSUER;
}

const cents = (euros: unknown): number | null => (typeof euros === "number" && Number.isFinite(euros) ? Math.round(euros * 100) : null);
const PI_RE = /^pi_[A-Za-z0-9]{1,100}$/;
const BRAND_RE = /^[a-z_]{2,20}$/;

// Marque et 4 derniers chiffres de la carte, relus chez Stripe (jamais stockés sur la course) ; en cas d'échec ou
// au-delà de 5 s : reçu sans détail. Seuls ces deux champs sont gardés en mémoire 10 min par course (par instance).
const STRIPE_TIMEOUT_MS = 5000;
const CARD_CACHE_MS = 10 * 60_000;
const CARD_CACHE_MAX = 500;
const cardCache = new Map<string, { brand: string | null; last4: string | null; at: number }>();
export const resetReceiptCacheForTests = (): void => cardCache.clear();

async function cardDetails(rideId: string, paymentId: unknown): Promise<{ brand: string | null; last4: string | null }> {
  const none = { brand: null, last4: null };
  if (typeof paymentId !== "string" || !PI_RE.test(paymentId)) return none;
  const key = `${rideId}:${paymentId}`;
  const hit = cardCache.get(key);
  if (hit && Date.now() - hit.at < CARD_CACHE_MS) return { brand: hit.brand, last4: hit.last4 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), STRIPE_TIMEOUT_MS);
    });
    const pi = await Promise.race([stripe.paymentIntents.retrieve(paymentId, { expand: ["payment_method"] }), timeout]);
    const pm = pi.payment_method;
    const card = pm && typeof pm === "object" ? pm.card : null;
    const brand = typeof card?.brand === "string" && BRAND_RE.test(card.brand) ? card.brand : null;
    const last4 = typeof card?.last4 === "string" && /^\d{4}$/.test(card.last4) ? card.last4 : null;
    if (cardCache.size >= CARD_CACHE_MAX) cardCache.clear();
    cardCache.set(key, { brand, last4, at: Date.now() });
    return { brand, last4 };
  } catch (err) {
    // Code d'erreur seulement : jamais d'identifiant de paiement ni de message Stripe dans les journaux.
    const code = err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string" ? (err as { code: string }).code : err instanceof Error && err.message === "timeout" ? "timeout" : "unknown";
    console.error(`[client/receipt] détail de carte indisponible (${code.slice(0, 60)})`);
    return none;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function paymentMethodOf(rideId: string, b: DocumentData): Promise<ReceiptPaymentMethod> {
  if (b.paymentStatus === "paid_wallet") return { kind: b.paidBy === "company" ? "company" : "wallet", brand: null, last4: null };
  if (b.paymentMethod === "card") return { kind: "card", ...(await cardDetails(rideId, b.paymentId)) };
  return { kind: "unknown", brand: null, last4: null };
}

export async function rideReceipt(uid: string, idRaw: unknown): Promise<Receipt> {
  const { id, b } = await ownBooking(uid, idRaw);
  const status = clientStatusOf(b);
  let kind: Receipt["kind"];
  let amountCents: number | null;
  if (status === "completed") {
    if (paymentStateOf(b) !== "paid") return fail(409, "receipt_unavailable", "Le reçu sera disponible une fois le paiement finalisé.");
    kind = "ride";
    // Limite connue : un remboursement partiel éventuel n'est pas déduit ici (montant encaissé, sinon prix).
    amountCents = cents(b.amountCaptured) ?? cents(b.prix);
  } else if (status === "cancelled") {
    const c = b.cancellation as DocumentData | undefined;
    const fee = typeof c?.feeCents === "number" && Number.isInteger(c.feeCents) ? c.feeCents : 0;
    if (fee <= 0 || c?.paymentOutcome !== "captured") return fail(409, "receipt_unavailable", "Aucun reçu pour cette course : aucune somme n'a été débitée.");
    kind = "cancellation_fee";
    amountCents = fee;
  } else {
    return fail(409, "receipt_unavailable", "Le reçu est disponible une fois la course terminée.");
  }
  if (amountCents === null || amountCents <= 0) return fail(409, "receipt_unavailable", "Reçu indisponible pour cette course.");
  const firstName = typeof b.driverId === "string" && b.driverId && kind === "ride" ? await driverFirstName(b.driverId) : null;
  const when = asTimestamp(b.driverCompletedAt) ?? asTimestamp(b.cancellation?.at) ?? asTimestamp(b.reservationDate);
  return {
    rideId: id,
    reservationId: typeof b.reservationId === "string" ? b.reservationId : id.slice(0, 8),
    kind,
    date: when ? when.toDate().toISOString() : null,
    depart: typeof b.depart === "string" ? b.depart.slice(0, 300) : "",
    arrivee: typeof b.arrivee === "string" ? b.arrivee.slice(0, 300) : "",
    amountCents,
    currency: "EUR",
    paymentMethod: await paymentMethodOf(id, b),
    driverFirstName: firstName,
    issuer: RECEIPT_ISSUER,
  };
}

async function driverFirstName(driverId: string): Promise<string | null> {
  const d = (await getAdminFirestore().collection("drivers").doc(driverId).get()).data();
  return d && d.status !== "deleted" && typeof d.firstName === "string" && d.firstName.trim() ? d.firstName.trim().slice(0, 60) : null;
}
