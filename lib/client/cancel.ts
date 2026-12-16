import { Timestamp, type DocumentData } from "firebase-admin/firestore";
import type Stripe from "stripe";
import { stripe } from "@/lib/stripe-server";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { driverCancellationOf } from "@/lib/rides/cancellation";
import { syncDriverHistoryInTx, syncRidePoolInTx, asTimestamp } from "@/lib/rides/pool";
import { syncRideTrackingInTx } from "@/lib/rides/location";
import { notifyDriverRideCancelled, notifyRideStatus } from "@/lib/push/events";
import { refundWalletForBooking } from "@/lib/wallet/server";
import { currentPeriodKey, refundCompanyWalletForBooking } from "@/lib/wallet/companyServer";
import { RIDE_LOCATIONS } from "@/lib/rides/location";
import { haversineKm } from "@/lib/pricing";
import { fail } from "@/lib/client/route";
import { getPricingConfig, type PricingConfig } from "@/lib/client/pricingConfig";
import { rideKindFor } from "@/lib/client/quote";
import { clientStatusOf, validBookingId } from "@/lib/client/rides";

// Annulation d'une course (lot M4a, D-028). Règles (paramétrables, `settings/pricing`) :
// - aucun chauffeur : gratuit ;
// - course immédiate : gratuite 5 min après l'acceptation, puis frais fixes (10 €) ;
// - course programmée : gratuite jusqu'à 1 h avant le départ, puis 50 % du prix ;
// - client absent (déclaré par le chauffeur, après 10 min sur place) : 50 % du prix, 10 € au moins.
// Les frais sont encaissés sur l'empreinte (capture partielle, le reste est libéré) ; la part du
// chauffeur (80 %) est écrite sur la course et dans son historique (`driverRides`).
// Ordre : transaction Firestore d'abord (course annulée, frais figés), puis Stripe (clés
// d'idempotence), puis résultat noté ; un paiement resté en échec est retenté à l'appel suivant.

export type CancelRule = "no_driver" | "no_driver_expired" | "immediate_free" | "immediate_after_grace" | "scheduled_free" | "scheduled_fee" | "no_show";

export interface CancelQuote {
  cancellable: boolean;
  code: string | null;
  feeCents: number;
  rule: CancelRule | null;
  freeUntil: string | null;
  totalCents: number;
  message: string;
}

const totalCentsOf = (b: DocumentData): number => Math.max(0, Math.round(Number(b.prix ?? 0) * 100));
// Les frais ne dépassent jamais l'empreinte réellement autorisée (Stripe refuse une capture supérieure).
const feeCapCents = (b: DocumentData): number =>
  b.paymentStatus === "authorized" && typeof b.amountAuthorized === "number" && Number.isFinite(b.amountAuthorized)
    ? Math.max(0, Math.round(b.amountAuthorized * 100))
    : Number.POSITIVE_INFINITY;
const euros = (c: number) => `${(c / 100).toFixed(2).replace(".", ",")} €`;
const hhmm = (d: Date) =>
  new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(d).replace(":", " h ");

export function noShowFeeCents(totalCents: number, config: PricingConfig): number {
  const c = config.cancellation;
  return Math.min(totalCents, Math.max(Math.round((totalCents * c.noShowFeePercent) / 100), c.noShowMinFeeCents));
}

export const driverShareOf = (feeCents: number, config: PricingConfig): { driverShareCents: number; platformShareCents: number } => {
  const driverShareCents = Math.round(feeCents * config.driverFeeShareRate);
  return { driverShareCents, platformShareCents: feeCents - driverShareCents };
};

const blocked = (code: string, message: string, totalCents: number): CancelQuote => ({
  cancellable: false, code, feeCents: 0, rule: null, freeUntil: null, totalCents, message,
});

// Fonction pure : frais d'annulation par le CLIENT d'une course, à l'instant `nowMs`.
export function computeCancellation(b: DocumentData, config: PricingConfig, nowMs: number): CancelQuote {
  const total = totalCentsOf(b);
  const status = clientStatusOf(b);
  if (status === "cancelled") return blocked("already_cancelled", "Cette course est déjà annulée.", total);
  if (status === "completed") return blocked("already_completed", "Cette course est terminée.", total);
  if (status === "in_progress") return blocked("ride_started", "La course a démarré : elle ne peut plus être annulée dans l'application. Contactez-nous.", total);
  const c = config.cancellation;
  if (status === "searching" || !b.driverId) {
    return { cancellable: true, code: null, feeCents: 0, rule: "no_driver", freeUntil: null, totalCents: total, message: "Annulation gratuite." };
  }
  const departure = asTimestamp(b.reservationDate)?.toMillis() ?? null;
  const created = asTimestamp(b.createdAt)?.toMillis() ?? null;
  const kind = b.rideKind === "immediate" || b.rideKind === "scheduled" ? b.rideKind : departure !== null && created !== null ? rideKindFor(departure, created) : "immediate";
  if (kind === "immediate") {
    const acceptedMs = asTimestamp(b.driverAcceptedAt)?.toMillis() ?? nowMs;
    const freeUntil = acceptedMs + c.immediateFreeMinutes * 60_000;
    if (nowMs <= freeUntil) {
      return { cancellable: true, code: null, feeCents: 0, rule: "immediate_free", freeUntil: new Date(freeUntil).toISOString(), totalCents: total, message: `Annulation gratuite jusqu'à ${hhmm(new Date(freeUntil))}.` };
    }
    const fee = Math.min(c.immediateFeeCents, total, feeCapCents(b));
    return { cancellable: true, code: null, feeCents: fee, rule: "immediate_after_grace", freeUntil: null, totalCents: total, message: fee > 0 ? `Annuler maintenant vous coûtera ${euros(fee)}.` : "Annulation gratuite." };
  }
  const freeUntil = (departure ?? nowMs) - c.scheduledFreeHoursBefore * 3_600_000;
  if (nowMs <= freeUntil) {
    return { cancellable: true, code: null, feeCents: 0, rule: "scheduled_free", freeUntil: new Date(freeUntil).toISOString(), totalCents: total, message: `Annulation gratuite jusqu'au ${new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(freeUntil))}.` };
  }
  const fee = Math.min(total, Math.round((total * c.scheduledFeePercent) / 100), feeCapCents(b));
  return { cancellable: true, code: null, feeCents: fee, rule: "scheduled_fee", freeUntil: null, totalCents: total, message: fee > 0 ? `Annuler maintenant vous coûtera ${euros(fee)}.` : "Annulation gratuite." };
}

export async function previewCancellation(uid: string, idRaw: unknown, nowMs: number = Date.now()): Promise<CancelQuote> {
  const id = validBookingId(idRaw);
  const b = (await getAdminFirestore().collection("bookings").doc(id).get()).data();
  if (!b || b.userId !== uid || !clientStatusOf(b)) return fail(404, "not_found", "Course introuvable.");
  return computeCancellation(b, await getPricingConfig(), nowMs);
}

export interface CancelResult {
  status: "cancelled";
  feeCents: number;
  rule: CancelRule | null;
  paymentOutcome: string;
}

export type Actor = { kind: "client"; uid: string } | { kind: "driver_no_show"; uid: string };

// Statuts de paiement pour lesquels l'annulation automatique n'est pas prise en charge.
const NO_SHOW_LOCATION_MAX_AGE_MS = 2 * 60_000;
const NO_SHOW_MAX_DISTANCE_M = 300;
const UNSUPPORTED_PAYMENT = new Set(["captured"]);
// Montant réellement débité du portefeuille (repli : le prix de la course).
const refundableCents = (b: DocumentData, total: number): number =>
  typeof b.walletAmountCents === "number" && Number.isFinite(b.walletAmountCents) && b.walletAmountCents > 0 ? Math.round(b.walletAmountCents) : total;
export const SETTLED = new Set(["captured", "released", "none", "refunded_wallet", "refunded_company", "fee_uncollected"]);

export async function cancelRide(
  actor: Actor,
  idRaw: unknown,
  opts: { expectedFeeCents?: number | null; now?: Date } = {}
): Promise<CancelResult> {
  const id = validBookingId(idRaw);
  const now = opts.now ?? new Date();
  const config = await getPricingConfig(now.getTime());
  const db = getAdminFirestore();
  const ref = db.collection("bookings").doc(id);
  const by = actor.kind === "client" ? "client" : "driver_no_show";

  let before: DocumentData | undefined;
  let after: DocumentData | undefined;
  let replay = false;

  await db.runTransaction(async (tx) => {
    replay = false;
    const [bookingSnap, driverSnap, locSnap] = await Promise.all([
      tx.get(ref),
      actor.kind === "driver_no_show" ? tx.get(db.collection("drivers").doc(actor.uid)) : Promise.resolve(null),
      actor.kind === "driver_no_show" ? tx.get(db.collection(RIDE_LOCATIONS).doc(id)) : Promise.resolve(null),
    ]);
    const b = bookingSnap.data();
    const owns = actor.kind === "client" ? b?.userId === actor.uid : b?.driverId === actor.uid;
    if (!b || !owns || !clientStatusOf(b)) return fail(404, "not_found", "Course introuvable.");

    // Appel répété : même résultat, le paiement éventuellement resté en échec est retenté.
    if (b.status === "cancelled") {
      if (b.cancellation?.by !== by) return fail(409, "not_cancellable", "Cette course est déjà annulée.", { reason: "already_cancelled" });
      replay = true;
      after = b;
      return;
    }

    let fee: number;
    let rule: CancelRule | null;
    if (actor.kind === "client") {
      const q = computeCancellation(b, config, now.getTime());
      if (!q.cancellable) return fail(409, "not_cancellable", q.message, { reason: q.code });
      // Frais > 0 : le client doit avoir vu et confirmé le montant (aucune facturation « à l'aveugle »).
      if (q.feeCents > 0 && (opts.expectedFeeCents === undefined || opts.expectedFeeCents === null)) {
        return fail(409, "fee_confirmation_required", "Des frais d'annulation s'appliquent : confirmez le montant avant d'annuler.", { newFeeCents: q.feeCents, rule: q.rule, message: q.message });
      }
      if (opts.expectedFeeCents !== undefined && opts.expectedFeeCents !== null && opts.expectedFeeCents !== q.feeCents) {
        return fail(409, "fee_changed", "Les frais d'annulation ont changé. Vérifiez le montant avant de confirmer.", { newFeeCents: q.feeCents, rule: q.rule, message: q.message });
      }
      fee = q.feeCents;
      rule = q.rule;
    } else {
      const arrived = asTimestamp(b.driverArrivedAt)?.toMillis();
      if (b.status !== "assigned" || !arrived) return fail(409, "not_arrived", "Signalez d'abord votre arrivée sur place.");
      // Attente décomptée à partir de l'arrivée ou de l'heure de départ prévue, si elle est postérieure.
      const departMs = asTimestamp(b.reservationDate)?.toMillis() ?? 0;
      const availableAt = Math.max(arrived, departMs) + config.cancellation.noShowWaitMinutes * 60_000;
      if (now.getTime() < availableAt) {
        return fail(409, "no_show_too_early", `Le client peut être déclaré absent après ${config.cancellation.noShowWaitMinutes} minutes d'attente.`, { availableAt: new Date(availableAt).toISOString() });
      }
      fee = Math.min(noShowFeeCents(totalCentsOf(b), config), feeCapCents(b));
      rule = "no_show";
    }
    // Paiements que l'application ne sait pas régler seule : l'admin traite.
    if (b.paymentMethod === "hybrid" || UNSUPPORTED_PAYMENT.has(String(b.paymentStatus))) {
      return fail(409, "contact_support", "Cette course ne peut pas être annulée dans l'application. Contactez-nous au +33 6 49 50 25 25.");
    }

    let proof: Record<string, number> | null = null;
    if (actor.kind === "driver_no_show") {
      // Le chauffeur doit être actif, et sa dernière position (moins de 2 min) à moins de 300 m du départ.
      if (!driverSnap?.exists || driverSnap.data()?.status !== "active") {
        return fail(403, "forbidden", "Votre compte chauffeur n'est pas actif.");
      }
      const loc = locSnap?.data();
      const at = loc?.ts instanceof Timestamp ? loc.ts.toMillis() : 0;
      const d = b.departCoords;
      const hasPoint = loc && loc.driverId === actor.uid && typeof loc.lat === "number" && typeof loc.lng === "number" && d && typeof d.lat === "number" && typeof d.lng === "number";
      const distanceM = hasPoint ? Math.round(haversineKm({ lat: loc.lat, lng: loc.lng }, { lat: d.lat, lng: d.lng }) * 1000) : null;
      if (distanceM === null || now.getTime() - at > NO_SHOW_LOCATION_MAX_AGE_MS || at - now.getTime() > 60_000 || distanceM > NO_SHOW_MAX_DISTANCE_M) {
        return fail(409, "not_on_site", "Votre position doit confirmer que vous êtes sur place (à moins de 300 m du départ).");
      }
      proof = { distanceMeters: distanceM, locationAgeSeconds: Math.max(0, Math.round((now.getTime() - at) / 1000)) };
    }
    const t = Timestamp.fromDate(now);
    const share = b.driverId ? driverShareOf(fee, config) : null;
    const changes: DocumentData = {
      status: "cancelled",
      cancelledAt: t,
      cancelledBy: by,
      cancellation: { by, at: t, feeCents: fee, rule, paymentOutcome: "pending", driverShareRate: config.driverFeeShareRate },
      updatedAt: t,
      ...(share ? { driverShareCents: share.driverShareCents, platformShareCents: share.platformShareCents } : {}),
    };
    tx.update(ref, changes);
    const finalBooking: DocumentData = { ...b, ...changes };
    syncRidePoolInTx(tx, id, finalBooking);
    syncDriverHistoryInTx(tx, id, b, finalBooking);
    syncRideTrackingInTx(tx, id, b, finalBooking);
    tx.set(db.collection("auditLogs").doc(), {
      actorUid: actor.uid,
      actorRole: actor.kind === "client" ? "client" : "driver",
      action: actor.kind === "client" ? "ride.client_cancel" : "ride.no_show",
      bookingId: id,
      details: { feeCents: fee, rule, paymentStatus: b.paymentStatus ?? null, ...(proof ? { onSite: proof } : {}) },
      at: t,
    });
    before = b;
    after = finalBooking;
  });

  const final = after as DocumentData;
  if (!replay && before) {
    // Après validation : les notifications n'altèrent jamais la réponse.
    const driverUid = driverCancellationOf(before, final);
    if (driverUid) await notifyDriverRideCancelled(id, driverUid, final);
    if (actor.kind === "driver_no_show") await notifyRideStatus("ride_cancelled", id, final, Timestamp.fromMillis(0));
  }

  const outcome = await settlePayment(id, now);
  const c = final.cancellation as DocumentData;
  if (outcome === "failed") {
    return fail(502, "payment_provider_failed", "La course est annulée mais le paiement n'a pas pu être réglé. Réessayez dans un instant.", { feeCents: c.feeCents });
  }
  return { status: "cancelled", feeCents: c.feeCents, rule: c.rule ?? null, paymentOutcome: outcome };
}

const isUnexpectedState = (err: unknown) => (err as { code?: string })?.code === "payment_intent_unexpected_state";

// Règle le paiement d'une course annulée. Idempotent : un résultat déjà enregistré est renvoyé tel quel.
export async function settlePayment(bookingId: string, now: Date = new Date()): Promise<string> {
  const db = getAdminFirestore();
  const ref = db.collection("bookings").doc(bookingId);
  const b = (await ref.get()).data();
  const c = b?.cancellation as DocumentData | undefined;
  if (!b || !c) return "none";
  if (SETTLED.has(c.paymentOutcome)) return c.paymentOutcome;
  const fee = Number(c.feeCents ?? 0);
  const total = totalCentsOf(b);
  const mark = async (paymentOutcome: string, extra: DocumentData = {}) => {
    await ref.update({ "cancellation.paymentOutcome": paymentOutcome, paymentUpdatedAt: Timestamp.fromDate(now), ...extra });
    return paymentOutcome;
  };
  try {
    if (b.paymentStatus === "authorized" && typeof b.paymentId === "string") {
      try {
        if (fee > 0) {
          await stripe.paymentIntents.capture(b.paymentId, { amount_to_capture: Math.min(fee, total) }, { idempotencyKey: `client-cancel-capture-${bookingId}-${fee}` });
          return await mark("captured", { paymentStatus: "captured", amountCaptured: fee / 100 });
        }
        await stripe.paymentIntents.cancel(b.paymentId, { cancellation_reason: "requested_by_customer" }, { idempotencyKey: `client-cancel-release-${bookingId}` });
        return await mark("released", { paymentStatus: "released" });
      } catch (err) {
        if (!isUnexpectedState(err)) throw err;
        // Course concurrente (webhook, admin) : on s'aligne sur l'état réel de l'empreinte.
        const pi: Stripe.PaymentIntent = await stripe.paymentIntents.retrieve(b.paymentId);
        if (pi.status === "canceled") return await mark("released", { paymentStatus: "released" });
        if (pi.status === "succeeded") return await mark("captured", { paymentStatus: "captured", amountCaptured: pi.amount_received / 100 });
        throw err;
      }
    }
    if (b.paymentStatus === "paid_wallet" && b.paidBy === "company" && typeof b.companyId === "string" && b.companyId) {
      // Course payée par l'entreprise : le solde de la société et le budget du membre sont recrédités.
      const refund = refundableCents(b, total) - fee;
      if (refund > 0) {
        await refundCompanyWalletForBooking({
          companyId: b.companyId, memberUid: String(b.actorUid ?? b.userId), amountCents: refund, bookingId,
          refundEventId: `cancel_refund_company_${bookingId}`,
          debitPeriod: currentPeriodKey(asTimestamp(b.createdAt)?.toDate() ?? now),
          description: `Annulation course ${b.reservationId ?? bookingId} — remboursement`,
        });
      }
      return await mark("refunded_company", { walletRefundedCents: Math.max(0, refund) });
    }
    if (b.paymentStatus === "paid_wallet" && typeof b.userId === "string") {
      const refund = refundableCents(b, total) - fee;
      if (refund > 0) {
        await refundWalletForBooking({
          userId: b.userId, amountCents: refund, bookingId, refundEventId: `cancel_refund_${bookingId}`,
          description: `Annulation course ${b.reservationId ?? bookingId} — remboursement`,
        });
      }
      return await mark("refunded_wallet", { walletRefundedCents: Math.max(0, refund) });
    }
    if (typeof b.setupIntentId === "string" && ["card_saved", "hold_in_progress", "action_required"].includes(String(b.paymentStatus))) {
      // Aucune empreinte posée : rien à libérer ; des frais éventuels restent à encaisser (admin).
      return await mark(fee > 0 ? "fee_uncollected" : "none");
    }
    return await mark("none");
  } catch (err) {
    console.error(`[client/cancel] paiement non réglé pour ${bookingId}:`, err);
    await ref.update({ "cancellation.paymentOutcome": "failed" }).catch(() => undefined);
    return "failed";
  }
}
