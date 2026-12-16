import { Timestamp, type DocumentData } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { notifyRideStatus } from "@/lib/push/events";
import { asTimestamp, syncRidePoolInTx } from "@/lib/rides/pool";
import { syncRideTrackingInTx } from "@/lib/rides/location";
import { rideKindFor } from "@/lib/client/quote";
import { SETTLED, settlePayment } from "@/lib/client/cancel";

// Annulation automatique faute de chauffeur (D-038, lot M4e). Course de l'appli Client sans chauffeur :
// - immédiate : 10 minutes après la commande ;
// - réservation : à l'heure prévue de départ.
// Sans frais : l'empreinte est libérée (même règlement que l'annulation sans frais), le client est prévenu une seule
// fois, la course sort du pool. Idempotent (transaction) ; déclenché à la lecture de la course, à la tentative
// d'acceptation par un chauffeur et par la tâche /api/cron/expire-rides.

export const NO_DRIVER_EXPIRY_MINUTES = 10;

const ms = (v: unknown): number | null => asTimestamp(v)?.toMillis() ?? null;

/** Instant limite d'attente d'un chauffeur, ou null si la course n'est pas concernée. */
export function expiryDeadlineMs(b: DocumentData | undefined): number | null {
  if (!b || b.source !== "client_app" || b.status !== "awaiting_driver" || b.driverId) return null;
  if (b.paymentStatus === "failed" || b.paymentStatus === "released") return null;
  const created = ms(b.createdAt);
  const departure = ms(b.reservationDate);
  if (created === null) return null;
  const kind = b.rideKind === "immediate" || b.rideKind === "scheduled" ? b.rideKind : departure !== null ? rideKindFor(departure, created) : "immediate";
  if (kind === "scheduled" && departure !== null) return departure;
  return created + NO_DRIVER_EXPIRY_MINUTES * 60_000;
}

export function isExpiredNoDriver(b: DocumentData | undefined, nowMs: number): boolean {
  const deadline = expiryDeadlineMs(b);
  return deadline !== null && nowMs >= deadline;
}

const isAutoCancelled = (b: DocumentData | undefined) => b?.status === "cancelled" && b.cancellation?.by === "no_driver";
const needsSettlement = (b: DocumentData | undefined) => isAutoCancelled(b) && !SETTLED.has(String(b?.cancellation?.paymentOutcome));

/**
 * Annule la course si elle est échue (sinon ne fait rien) et règle le paiement (libération). Renvoie true si la course
 * est (ou vient d'être) annulée automatiquement. `known` : lecture déjà faite par l'appelant (évite une transaction inutile).
 * Ne lève jamais d'exception.
 */
export async function expireRideIfDue(id: string, now: Date = new Date(), known?: DocumentData): Promise<boolean> {
  try {
    if (known && !isExpiredNoDriver(known, now.getTime()) && !needsSettlement(known)) return isAutoCancelled(known);
    const db = getAdminFirestore();
    const ref = db.collection("bookings").doc(id);
    let expired = null as DocumentData | null;
    let created = false as boolean;
    await db.runTransaction(async (tx) => {
      expired = null;
      created = false;
      const b = (await tx.get(ref)).data();
      if (isAutoCancelled(b)) {
        expired = b!;
        return;
      }
      if (!isExpiredNoDriver(b, now.getTime())) return;
      const t = Timestamp.fromDate(now);
      const changes: DocumentData = {
        status: "cancelled",
        cancelledAt: t,
        cancelledBy: "no_driver",
        cancellation: { by: "no_driver", at: t, feeCents: 0, rule: "no_driver_expired", paymentOutcome: "pending" },
        updatedAt: t,
      };
      tx.update(ref, changes);
      const final: DocumentData = { ...b, ...changes };
      syncRidePoolInTx(tx, id, final);
      syncRideTrackingInTx(tx, id, b, final);
      tx.set(db.collection("auditLogs").doc(), {
        actorUid: "system",
        actorRole: "system",
        action: "ride.expire_no_driver",
        bookingId: id,
        details: { feeCents: 0, paymentStatus: b?.paymentStatus ?? null },
        at: t,
      });
      expired = final;
      created = true;
    });
    if (!expired) return false;
    // Après validation : règlement (idempotent, réessayé tant qu'il n'est pas abouti) puis notification (clé unique par course).
    const final: DocumentData = expired;
    if (!SETTLED.has(String(final.cancellation?.paymentOutcome))) await settlePayment(id, now);
    if (created) await notifyRideStatus("ride_cancelled", id, final, Timestamp.fromMillis(0));
    return true;
  } catch (err) {
    console.error(`[expire] annulation automatique impossible pour ${id}:`, err);
    return false;
  }
}

/** Balayage (tâche planifiée) : courses échues, et règlements d'annulations automatiques restés en attente. */
export async function sweepExpiredRides(now: Date = new Date(), limit = 200): Promise<{ checked: number; expired: number }> {
  const db = getAdminFirestore();
  const waiting = await db.collection("bookings").where("status", "==", "awaiting_driver").limit(limit).get();
  const pending = await db.collection("bookings").where("cancellation.paymentOutcome", "in", ["pending", "failed"]).limit(limit).get();
  let expired = 0;
  let checked = 0;
  for (const d of [...waiting.docs, ...pending.docs.filter((x) => x.data().cancellation?.by === "no_driver")]) {
    const b = d.data();
    if (!isExpiredNoDriver(b, now.getTime()) && !needsSettlement(b)) continue;
    checked += 1;
    if (await expireRideIfDue(d.id, now)) expired += 1;
  }
  return { checked, expired };
}
