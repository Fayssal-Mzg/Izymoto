import { Timestamp, type DocumentData } from "firebase-admin/firestore";
import type Stripe from "stripe";
import { stripe } from "@/lib/stripe-server";
import { getAdminAuth, getAdminFirestore } from "@/lib/firebase/admin-server";
import { PAYMENT_INTENT_ID_RE, acquireClaim, abandonClaim, finishClaimInTransaction, readClaim, rejectClaim } from "@/lib/payments/claims";
import { getOrCreateStripeCustomer, holdScheduledFor, isDeferredHold, SETUP_INTENT_ID_RE } from "@/lib/payments/deferredHold";
import { refreshRidePoolSafe, syncRidePoolInTx } from "@/lib/rides/pool";
import { notifyRidesAvailable } from "@/lib/push/events";
import { sendClientOrderEmail } from "@/lib/emails/clientOrderEmail";
import { ClientApiError, fail, type ClientContext } from "@/lib/client/route";
import { getPricingConfig } from "@/lib/client/pricingConfig";
import { COLLECTION_QUOTES, computeClientPrice, rideKindFor, type RideKind } from "@/lib/client/quote";
import { clientStatusOf, type ClientRideStatus } from "@/lib/client/rides";
import { isPhoneVerifiedProfile } from "@/lib/phone/verification";

// Commande depuis l'appli Client (lot M4a) : le prix est RECALCULÉ ici à partir du devis stocké
// (jamais depuis l'appli), l'empreinte est posée comme sur le site (capture manuelle) sur le
// Customer Stripe du compte, puis `finalize` crée la réservation SEULEMENT si le paiement est
// autorisé (même verrou `paymentClaims`, mêmes champs que finalize-card-booking /
// finalize-deferred-booking). Un devis = une commande.

const QUOTE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NOTE_MAX = 500;
const LUGGAGE_MAX = 5;
const EXPIRY_GRACE_MS = 0;
// Version d'API de la clé éphémère : celle du SDK Stripe de l'appli (surcharge possible).
const EPHEMERAL_KEY_API_VERSION = () => process.env.STRIPE_EPHEMERAL_KEY_API_VERSION || "2023-10-16";

export interface StoredOrder {
  kind: "payment" | "setup";
  intentId: string;
  totalCents: number;
  departureAt: string;
  immediate: boolean;
  rideKind: RideKind;
  priorityCents: number;
  deferred: boolean;
  note: string | null;
  luggage: number;
  createdAt: Timestamp;
}

const quoteRef = (id: string) => getAdminFirestore().collection(COLLECTION_QUOTES).doc(id);

const genReservationId = () => `CMD-${Math.random().toString(36).substring(2, 10).toUpperCase()}`;

export interface OrderParams {
  orderId: string;
  intentType: "payment" | "setup";
  clientSecret: string;
  paymentIntentId?: string;
  setupIntentId?: string;
  customerId: string;
  ephemeralKeySecret: string;
  totalCents: number;
  currency: "EUR";
  holdScheduledFor: string | null;
}

async function paymentSheetParams(orderId: string, order: StoredOrder, customerId: string, clientSecret: string): Promise<OrderParams> {
  let key: Stripe.EphemeralKey;
  try {
    key = await stripe.ephemeralKeys.create({ customer: customerId }, { apiVersion: EPHEMERAL_KEY_API_VERSION() } as Stripe.RequestOptions);
  } catch (err) {
    console.error("[client/orders] clé éphémère :", err);
    return fail(502, "payment_provider_failed", "Le paiement est momentanément indisponible.");
  }
  return {
    orderId,
    intentType: order.kind,
    clientSecret,
    ...(order.kind === "payment" ? { paymentIntentId: order.intentId } : { setupIntentId: order.intentId }),
    customerId,
    ephemeralKeySecret: key.secret ?? "",
    totalCents: order.totalCents,
    currency: "EUR",
    holdScheduledFor: order.deferred ? holdScheduledFor(order.departureAt).toISOString() : null,
  };
}

const OPEN_PI = new Set(["requires_payment_method", "requires_confirmation", "requires_action", "processing"]);

// Réouverture d'une commande déjà créée pour ce devis (nouvelle tentative réseau, retour sur l'écran).
async function reopen(client: ClientContext, orderId: string, order: StoredOrder): Promise<OrderParams> {
  try {
    const customerId = await getOrCreateStripeCustomer(client.uid, client.email);
    if (order.kind === "payment") {
      const pi = await stripe.paymentIntents.retrieve(order.intentId);
      if (pi.metadata?.userId !== client.uid) return fail(404, "quote_not_found", "Devis introuvable.");
      if (pi.status === "requires_capture") return fail(409, "already_authorized", "Le paiement est déjà autorisé.", { orderId });
      if (!OPEN_PI.has(pi.status) || !pi.client_secret) return fail(409, "quote_used", "Ce devis a déjà été utilisé. Refaites un devis.");
      return paymentSheetParams(orderId, order, customerId, pi.client_secret);
    }
    const si = await stripe.setupIntents.retrieve(order.intentId);
    if (si.metadata?.userId !== client.uid) return fail(404, "quote_not_found", "Devis introuvable.");
    if (si.status === "succeeded") return fail(409, "already_authorized", "La carte est déjà enregistrée.", { orderId });
    if (!OPEN_PI.has(si.status) || !si.client_secret) return fail(409, "quote_used", "Ce devis a déjà été utilisé. Refaites un devis.");
    return paymentSheetParams(orderId, order, customerId, si.client_secret);
  } catch (err) {
    if (err instanceof ClientApiError) throw err;
    console.error("[client/orders] réouverture :", err);
    return fail(502, "payment_provider_failed", "Le paiement est momentanément indisponible.");
  }
}

export async function createOrder(client: ClientContext, body: Record<string, unknown>, now: Date = new Date()): Promise<OrderParams> {
  const quoteId = body.quoteId;
  if (typeof quoteId !== "string" || !QUOTE_ID_RE.test(quoteId)) return fail(400, "invalid_request", "Devis invalide.");
  let note: string | null = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string" || body.note.length > NOTE_MAX) return fail(400, "invalid_request", "Note trop longue (500 caractères au plus).");
    note = body.note.trim() || null;
  }
  let luggage = 0;
  if (body.luggage !== undefined && body.luggage !== null) {
    if (typeof body.luggage !== "number" || !Number.isInteger(body.luggage) || body.luggage < 0 || body.luggage > LUGGAGE_MAX) {
      return fail(400, "invalid_request", "Nombre de bagages invalide.");
    }
    luggage = body.luggage;
  }
  let expected: number | null = null;
  if (body.expectedTotalCents !== undefined && body.expectedTotalCents !== null) {
    if (typeof body.expectedTotalCents !== "number" || !Number.isFinite(body.expectedTotalCents)) {
      return fail(400, "invalid_request", "Prix affiché invalide.");
    }
    expected = Math.round(body.expectedTotalCents);
  }

  const snap = await quoteRef(quoteId).get();
  const q = snap.data();
  // Devis d'un autre compte : même réponse qu'un devis inexistant.
  if (!snap.exists || !q || q.uid !== client.uid) return fail(404, "quote_not_found", "Devis introuvable.");
  if (q.order) return reopen(client, quoteId, q.order as StoredOrder);
  if ((q.expiresAt as Timestamp).toMillis() + EXPIRY_GRACE_MS < now.getTime()) {
    return fail(409, "quote_expired", "Ce devis a expiré. Refaites un devis pour connaître le prix actuel.");
  }

  const phone = typeof client.user?.phoneNumber === "string" ? client.user.phoneNumber.replace(/\D/g, "") : "";
  if (phone.length < 6) return fail(400, "phone_required", "Renseignez votre numéro de téléphone dans votre profil pour commander.");
  if (!isPhoneVerifiedProfile(client.user)) {
    return fail(409, "phone_not_verified", "Vérifiez votre numéro de téléphone par SMS pour commander.");
  }

  // Prix recalculé à l'instant de la commande, depuis des données stockées par le serveur.
  const immediate = q.mode === "now";
  const departure = immediate ? new Date(now.getTime() + 15 * 60_000) : new Date(String(q.laterAt));
  if (!immediate && departure.getTime() - now.getTime() < 10 * 60_000) {
    return fail(409, "quote_expired", "L'heure de départ est trop proche : refaites un devis.");
  }
  const config = await getPricingConfig();
  const price = computeClientPrice(
    { depart: q.depart.address, arrivee: q.arrivee.address, distanceKm: typeof q.distanceKm === "number" ? q.distanceKm : null, departureAt: departure },
    config,
    now
  );
  if (price.totalCents !== q.totalCents || (expected !== null && expected !== price.totalCents)) {
    return fail(409, "price_changed", "Le prix de la course a changé. Vérifiez le nouveau tarif avant de confirmer.", {
      newTotalCents: price.totalCents,
      previousTotalCents: expected ?? q.totalCents,
    });
  }

  const departureIso = departure.toISOString();
  const deferred = isDeferredHold(departureIso, now);
  const rideKind = rideKindFor(departure.getTime(), now.getTime());
  const meta: Record<string, string> = {
    userId: client.uid,
    quoteId,
    source: "client_app",
    paymentMode: deferred ? "card_deferred" : "card",
    totalAmountCents: String(price.totalCents),
    depart: String(q.depart.address).slice(0, 500),
    arrivee: String(q.arrivee.address).slice(0, 500),
    reservationDate: departureIso,
    prioriteReservation: String(price.priorityCents > 0),
    ...(typeof q.distanceKm === "number" ? { distance: String(q.distanceKm) } : {}),
  };

  let order: StoredOrder;
  let clientSecret: string;
  let customerId: string;
  try {
    customerId = await getOrCreateStripeCustomer(client.uid, client.email);
    if (deferred) {
      const si = await stripe.setupIntents.create(
        { customer: customerId, usage: "off_session", payment_method_types: ["card"], metadata: meta },
        { idempotencyKey: `client-order-seti-${quoteId}` }
      );
      order = { kind: "setup", intentId: si.id, totalCents: price.totalCents, departureAt: departureIso, immediate, rideKind, priorityCents: price.priorityCents, deferred, note, luggage, createdAt: Timestamp.fromDate(now) };
      clientSecret = si.client_secret ?? "";
    } else {
      const pi = await stripe.paymentIntents.create(
        {
          amount: price.totalCents,
          currency: "eur",
          customer: customerId,
          capture_method: "manual",
          setup_future_usage: "off_session",
          automatic_payment_methods: { enabled: true },
          metadata: meta,
        },
        { idempotencyKey: `client-order-pi-${quoteId}` }
      );
      order = { kind: "payment", intentId: pi.id, totalCents: price.totalCents, departureAt: departureIso, immediate, rideKind, priorityCents: price.priorityCents, deferred, note, luggage, createdAt: Timestamp.fromDate(now) };
      clientSecret = pi.client_secret ?? "";
    }
  } catch (err) {
    if (err instanceof ClientApiError) throw err;
    const code = (err as { type?: string })?.type;
    console.error("[client/orders] création de l'intention :", err);
    if (code === "StripeIdempotencyError") return fail(409, "order_in_progress", "Commande déjà en cours pour ce devis. Réessayez dans un instant.");
    return fail(502, "payment_provider_failed", "Le paiement est momentanément indisponible.");
  }
  if (!clientSecret) return fail(502, "payment_provider_failed", "Le paiement est momentanément indisponible.");

  // Rattache l'intention au devis ; une commande concurrente déjà rattachée l'emporte.
  const db = getAdminFirestore();
  const attached = await db.runTransaction(async (tx) => {
    const cur = (await tx.get(quoteRef(quoteId))).data();
    if (!cur || cur.order) return false;
    tx.update(quoteRef(quoteId), { order });
    return true;
  });
  if (!attached) return reopen(client, quoteId, ((await quoteRef(quoteId).get()).data()?.order ?? order) as StoredOrder);
  return paymentSheetParams(quoteId, order, customerId, clientSecret);
}

// ------------------------------------------------------------------------------------------
// Finalisation

export interface FinalizeResult {
  bookingId: string;
  reservationId: string;
  status: ClientRideStatus;
  paymentStatus: string;
}

const conflict = (code: string, message: string, extra: Record<string, unknown> = {}): never => fail(409, code, message, extra);

function bookingFor(client: ClientContext, orderId: string, q: DocumentData, o: StoredOrder, departure: Date, reservationId: string): DocumentData {
  const displayName = typeof client.user?.displayName === "string" ? client.user.displayName.trim() : "";
  const booking: DocumentData = {
    userId: client.uid,
    email: client.email ?? null,
    name: displayName.slice(0, 200) || (client.email ?? ""),
    phone: String(client.user?.phoneVerifiedNumber ?? "").slice(0, 40),
    depart: q.depart.address,
    arrivee: q.arrivee.address,
    departCoords: { lat: q.depart.lat, lng: q.depart.lng },
    arriveeCoords: { lat: q.arrivee.lat, lng: q.arrivee.lng },
    prioriteReservation: o.priorityCents > 0,
    reservationDate: Timestamp.fromDate(departure),
    prix: o.totalCents / 100,
    reservationId,
    accountType: "registered",
    status: "awaiting_driver",
    isPaid: false,
    // Marqueur posé uniquement par le serveur (le rejeu l'exige).
    serverFinalized: true,
    source: "client_app",
    quoteId: orderId,
    rideKind: o.rideKind,
    luggage: o.luggage,
    createdAt: Timestamp.now(),
  };
  if (o.note) booking.notes = o.note;
  if (typeof q.distanceKm === "number") booking.distance = q.distanceKm;
  if (typeof q.durationSeconds === "number") booking.duree = Math.max(1, Math.round(q.durationSeconds / 60));
  return booking;
}

// Envoie l'e-mail de confirmation UNE seule fois : le drapeau est posé dans une transaction avant
// l'envoi, retiré si l'envoi échoue (un rejeu de la finalisation pourra le renvoyer).
async function sendConfirmationOnce(bookingRef: FirebaseFirestore.DocumentReference, o: StoredOrder): Promise<void> {
  const db = getAdminFirestore();
  const claimed = await db.runTransaction(async (tx) => {
    const b = (await tx.get(bookingRef)).data();
    if (!b || b.confirmationEmailSentAt || typeof b.email !== "string" || !b.email.includes("@")) return null;
    tx.update(bookingRef, { confirmationEmailSentAt: Timestamp.now() });
    return b;
  });
  if (!claimed) return;
  try {
    await sendClientOrderEmail({
      to: claimed.email,
      clientName: typeof claimed.name === "string" ? claimed.name : null,
      reservationId: claimed.reservationId,
      depart: claimed.depart,
      arrivee: claimed.arrivee,
      departureAt: (claimed.reservationDate as Timestamp).toDate(),
      totalCents: o.totalCents,
      deferredHold: o.deferred,
    });
  } catch (err) {
    console.error("[client/orders] e-mail de confirmation non envoyé :", err);
    await bookingRef.update({ confirmationEmailSentAt: null }).catch(() => undefined);
  }
}

export async function finalizeOrder(client: ClientContext, orderId: unknown, now: Date = new Date()): Promise<FinalizeResult> {
  if (typeof orderId !== "string" || !QUOTE_ID_RE.test(orderId)) return fail(404, "order_not_found", "Commande introuvable.");
  const qSnap = await quoteRef(orderId).get();
  const q = qSnap.data();
  if (!qSnap.exists || !q || q.uid !== client.uid || !q.order) return fail(404, "order_not_found", "Commande introuvable.");
  const o = q.order as StoredOrder;
  const db = getAdminFirestore();

  if (o.kind === "setup") return finalizeSetup(client, orderId, q, o, now);

  // --- empreinte immédiate
  if (!PAYMENT_INTENT_ID_RE.test(o.intentId)) return conflict("order_inconsistent", "Commande incohérente.");
  let pi: Stripe.PaymentIntent;
  try {
    pi = await stripe.paymentIntents.retrieve(o.intentId);
  } catch {
    return fail(502, "payment_provider_failed", "Le paiement est momentanément indisponible.");
  }
  if (pi.metadata?.userId !== client.uid || pi.metadata?.quoteId !== orderId || pi.amount !== o.totalCents) {
    return conflict("order_inconsistent", "Commande incohérente avec le paiement.");
  }
  return finalizeCard(client, orderId, q, o, pi, now);
}

// Webhook `amount_capturable_updated` d'une intention de l'appli : la réservation est créée même si
// l'appli n'a jamais appelé `finalize` (appli fermée après la saisie de la carte). Même chemin
// idempotent (verrou `paymentClaims`), aucune erreur remontée au webhook.
export async function finalizeFromWebhook(pi: Stripe.PaymentIntent, now: Date = new Date()): Promise<void> {
  try {
    const uid = pi.metadata?.userId;
    const orderId = pi.metadata?.quoteId;
    if (pi.metadata?.source !== "client_app" || typeof uid !== "string" || !uid || typeof orderId !== "string" || !QUOTE_ID_RE.test(orderId)) return;
    if (pi.status !== "requires_capture" || !PAYMENT_INTENT_ID_RE.test(pi.id)) return;
    const q = (await quoteRef(orderId).get()).data();
    const o = q?.order as StoredOrder | undefined;
    if (!q || q.uid !== uid || !o || o.kind !== "payment" || o.intentId !== pi.id || pi.amount !== o.totalCents) return;
    const user = (await getAdminFirestore().collection("users").doc(uid).get()).data();
    const authUser = await getAdminAuthUser(uid);
    const client: ClientContext = { uid, email: authUser?.email ?? (typeof user?.email === "string" ? user.email : null), emailVerified: !!authUser?.emailVerified, user };
    await finalizeCard(client, orderId, q, o, pi, now);
  } catch (err) {
    // Finalisation concurrente : on laisse remonter pour que le webhook réponde 500 et que Stripe retente.
    if (err instanceof ClientApiError && err.code === "in_progress") throw err;
    if (!(err instanceof ClientApiError)) console.error("[client/orders] finalisation par webhook :", err);
  }
}

// Webhook `setup_intent.succeeded` d'une intention de l'appli (carte enregistrée pour un départ à 5 jours ou plus) :
// la réservation est créée même si l'appli a été fermée pendant l'authentification 3-D Secure. Même chemin que
// `finalize` (transaction sur la réservation `deferred_<seti>` : une seule réservation, rejeu sans effet). Mêmes
// contrôles que `finalize` : propriétaire du devis, devis rattaché à cette intention, source. Aucune erreur métier
// n'est remontée ; une panne Stripe l'est (le webhook répond 500, Stripe retente).
export async function finalizeSetupFromWebhook(si: Stripe.SetupIntent, now: Date = new Date()): Promise<void> {
  try {
    const uid = si.metadata?.userId;
    const orderId = si.metadata?.quoteId;
    if (si.metadata?.source !== "client_app" || typeof uid !== "string" || !uid || typeof orderId !== "string" || !QUOTE_ID_RE.test(orderId)) return;
    if (si.status !== "succeeded" || !SETUP_INTENT_ID_RE.test(si.id)) return;
    const q = (await quoteRef(orderId).get()).data();
    const o = q?.order as StoredOrder | undefined;
    if (!q || q.uid !== uid || !o || o.kind !== "setup" || o.intentId !== si.id) return;
    const user = (await getAdminFirestore().collection("users").doc(uid).get()).data();
    const authUser = await getAdminAuthUser(uid);
    const client: ClientContext = { uid, email: authUser?.email ?? (typeof user?.email === "string" ? user.email : null), emailVerified: !!authUser?.emailVerified, user };
    await finalizeSetup(client, orderId, q, o, now);
  } catch (err) {
    if (err instanceof ClientApiError && err.code === "payment_provider_failed") throw err;
    if (!(err instanceof ClientApiError)) console.error("[client/orders] finalisation de la carte par webhook :", err);
  }
}

async function getAdminAuthUser(uid: string): Promise<{ email?: string | null; emailVerified?: boolean } | null> {
  try {
    return await getAdminAuth().getUser(uid);
  } catch {
    return null;
  }
}

async function finalizeCard(client: ClientContext, orderId: string, q: DocumentData, o: StoredOrder, pi: Stripe.PaymentIntent, now: Date): Promise<FinalizeResult> {
  const db = getAdminFirestore();
  const bookingRef = db.collection("bookings").doc(`card_${pi.id}`);

  const replay = async (): Promise<FinalizeResult> => {
    const b = (await bookingRef.get()).data();
    if (!b || b.serverFinalized !== true || b.userId !== client.uid || b.paymentId !== pi.id) {
      return conflict("order_inconsistent", "Réservation incohérente avec ce paiement.");
    }
    await sendConfirmationOnce(bookingRef, o);
    return { bookingId: bookingRef.id, reservationId: String(b.reservationId ?? ""), status: clientStatusOf(b) ?? "searching", paymentStatus: String(b.paymentStatus ?? "authorized") };
  };

  if (pi.status !== "requires_capture") {
    const claim = await readClaim(pi.id);
    if (claim && claim.state === "done" && claim.userId === client.uid) return replay();
    return conflict("payment_not_authorized", "Le paiement n'est pas encore autorisé.", { stripeStatus: pi.status });
  }

  const claim = await acquireClaim(pi.id, client.uid, "card");
  if (claim.kind === "forbidden") return conflict("order_inconsistent", "Opération déjà enregistrée.");
  if (claim.kind === "in_progress") return conflict("in_progress", "Finalisation déjà en cours. Réessayez dans un instant.");
  if (claim.kind === "rejected") return conflict("payment_rejected", "Ce paiement a été refusé : aucune réservation ne peut lui être rattachée.");
  if (claim.kind === "done") return replay();
  const requestId = claim.requestId;

  let departure = new Date(o.departureAt);
  if (departure.getTime() < now.getTime()) {
    if (o.immediate) departure = now;
    else {
      // Départ programmé dépassé pendant le paiement : empreinte libérée, aucune réservation.
      const mine = await rejectClaim(pi.id, requestId);
      if (!mine) return conflict("in_progress", "Finalisation déjà en cours. Réessayez dans un instant.");
      let released = false;
      try {
        await stripe.paymentIntents.cancel(pi.id);
        released = true;
      } catch (err) {
        console.error("[client/orders] empreinte non libérée :", err);
      }
      return conflict("date_in_past", "L'heure de départ est dépassée : l'empreinte a été libérée.", { holdReleased: released });
    }
  }

  try {
    const reservationId = genReservationId();
    const booking = {
      ...bookingFor(client, orderId, q, o, departure, reservationId),
      amountAuthorized: o.totalCents / 100,
      paymentId: pi.id,
      paymentMethod: "card",
      paymentStatus: "authorized",
    };
    let planted = false;
    const done = await finishClaimInTransaction(pi.id, requestId, async (tx) => {
      const snap = await tx.get(bookingRef);
      if (snap.exists) {
        planted = true;
        return null;
      }
      tx.set(bookingRef, booking);
      syncRidePoolInTx(tx, bookingRef.id, booking);
      return { result: null, bookingId: bookingRef.id, reservationId };
    });
    if (!done.ok) {
      if (planted) {
        await rejectClaim(pi.id, requestId);
        return conflict("order_inconsistent", "Opération déjà enregistrée.");
      }
      return conflict("in_progress", "Finalisation déjà en cours. Réessayez dans un instant.");
    }
    await refreshRidePoolSafe(bookingRef.id);
    await notifyRidesAvailable(bookingRef.id);
    await sendConfirmationOnce(bookingRef, o);
    return { bookingId: bookingRef.id, reservationId, status: "searching", paymentStatus: "authorized" };
  } catch (err) {
    if (!(err instanceof ClientApiError)) await abandonClaim(pi.id, requestId).catch(() => undefined);
    throw err;
  }
}

async function finalizeSetup(client: ClientContext, orderId: string, q: DocumentData, o: StoredOrder, now: Date): Promise<FinalizeResult> {
  if (!SETUP_INTENT_ID_RE.test(o.intentId)) return conflict("order_inconsistent", "Commande incohérente.");
  const db = getAdminFirestore();
  let si: Stripe.SetupIntent;
  try {
    si = await stripe.setupIntents.retrieve(o.intentId);
  } catch {
    return fail(502, "payment_provider_failed", "Le paiement est momentanément indisponible.");
  }
  if (si.metadata?.userId !== client.uid || si.metadata?.quoteId !== orderId) {
    return conflict("order_inconsistent", "Commande incohérente avec le paiement.");
  }
  const bookingRef = db.collection("bookings").doc(`deferred_${si.id}`);
  const replay = async (): Promise<FinalizeResult> => {
    const b = (await bookingRef.get()).data();
    if (!b || b.serverFinalized !== true || b.userId !== client.uid || b.setupIntentId !== si.id) {
      return conflict("order_inconsistent", "Réservation incohérente avec ce paiement.");
    }
    await sendConfirmationOnce(bookingRef, o);
    return { bookingId: bookingRef.id, reservationId: String(b.reservationId ?? ""), status: clientStatusOf(b) ?? "searching", paymentStatus: String(b.paymentStatus ?? "card_saved") };
  };
  if ((await bookingRef.get()).exists) return replay();
  if (si.status !== "succeeded") return conflict("payment_not_authorized", "La carte n'est pas encore enregistrée.", { stripeStatus: si.status });
  const departure = new Date(o.departureAt);
  if (departure.getTime() < now.getTime() || !isDeferredHold(o.departureAt, new Date(o.createdAt.toMillis()))) {
    return conflict("date_in_past", "L'heure de départ est dépassée : refaites un devis.");
  }
  const reservationId = genReservationId();
  const booking = {
    ...bookingFor(client, orderId, q, o, departure, reservationId),
    setupIntentId: si.id,
    paymentMethod: "card",
    paymentStatus: "card_saved",
    deferredHold: true,
    holdScheduledFor: Timestamp.fromDate(holdScheduledFor(o.departureAt)),
    holdAttempts: 0,
    holdCleanedAt: null,
  };
  const created = await db.runTransaction(async (tx) => {
    if ((await tx.get(bookingRef)).exists) return false;
    tx.set(bookingRef, booking);
    syncRidePoolInTx(tx, bookingRef.id, booking);
    return true;
  });
  if (!created) return replay();
  await refreshRidePoolSafe(bookingRef.id);
  await notifyRidesAvailable(bookingRef.id);
  await sendConfirmationOnce(bookingRef, o);
  return { bookingId: bookingRef.id, reservationId, status: "searching", paymentStatus: "card_saved" };
}
