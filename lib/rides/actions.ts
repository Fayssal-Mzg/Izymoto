import { FieldValue, Timestamp, type DocumentData } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { samePhone } from "@/lib/phone/e164";
import { COMMISSION_RATE, sharesFor, syncDriverHistoryInTx, syncRidePoolInTx } from "@/lib/rides/pool";
import {
  departureOf,
  EN_ROUTE_MAX_LEAD_MINUTES,
  isTrackingWindowOpen,
  isEnRouteOpeningTracking,
  syncRideTrackingInTx,
  trackingOpensAtFor,
} from "@/lib/rides/location";
import { notifyClientRideCancelled, notifyDriverRideCancelled, notifyRideAvailable, notifyRideStatus } from "@/lib/push/events";
import { driverCancellationOf } from "@/lib/rides/cancellation";
import { isExpiredNoDriver } from "@/lib/client/expire";

// Actions du chauffeur sur une course (lot 2.1) : exécutées par le serveur, en
// transaction, le chauffeur étant identifié par son jeton. Mêmes règles métier que
// l'ancien lib/firebase/dispatch.ts, désormais hors de portée du navigateur.

export type RideAction = "accept" | "en_route" | "arrived" | "start" | "complete" | "release";

export class RideActionError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "RideActionError";
  }
}

const fail = (status: number, code: string, message: string): never => {
  throw new RideActionError(status, code, message);
};

const BOOKING_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;

// Journal d'audit des actions sensibles (D-012), écrit dans la même transaction.
function audit(
  tx: FirebaseFirestore.Transaction,
  entry: { actorUid: string; actorRole: "driver" | "admin"; action: string; bookingId: string; details?: DocumentData }
) {
  tx.set(getAdminFirestore().collection("auditLogs").doc(), { ...entry, at: Timestamp.now() });
}

export async function runRideAction(
  driverUid: string,
  action: RideAction,
  bookingId: unknown,
  reason?: unknown
): Promise<{ status: string }> {
  if (typeof bookingId !== "string" || !BOOKING_ID_RE.test(bookingId)) {
    fail(400, "INVALID_BOOKING", "Course invalide.");
  }
  const id = bookingId as string;
  const db = getAdminFirestore();
  const rideRef = db.collection("bookings").doc(id);
  const driverRef = db.collection("drivers").doc(driverUid);

  let committed: { ride: DocumentData; at: Timestamp } | null = null;
  let result: { status: string };
  try {
  result = await db.runTransaction(async (tx) => {
    // Nouvelle tentative après contention : le résultat d'une tentative abandonnée ne doit pas
    // déclencher de notification si la tentative suivante ne modifie rien (appel répété).
    committed = null;
    const [rideSnap, driverSnap] = await Promise.all([tx.get(rideRef), tx.get(driverRef)]);
    const ride = rideSnap.data();
    const driver = driverSnap.data();
    if (!ride) return fail(404, "NOT_FOUND", "Cette course n'existe plus.");
    if (!driver || driver.status !== "active") {
      return fail(403, "DRIVER_NOT_ACTIVE", "Votre compte chauffeur n'est pas validé.");
    }
    const now = Timestamp.now();
    let changes: DocumentData;
    let opensAtFallback = false;
    let openedEarly = false;

    if (action === "accept") {
      if (driver.availability !== "online") {
        fail(409, "DRIVER_OFFLINE", "Vous devez être en service pour accepter une course.");
      }
      if (ride.status !== "awaiting_driver" || ride.driverId) {
        fail(409, "ALREADY_TAKEN", "Cette course a déjà été acceptée.");
      }
      if (ride.paymentStatus === "failed" || ride.paymentStatus === "released") {
        fail(409, "NOT_AVAILABLE", "Cette course n'est plus disponible.");
      }
      // D-038 : une course sans chauffeur échue ne s'accepte plus (elle est annulée juste après).
      if (isExpiredNoDriver(ride, now.toMillis())) fail(409, "EXPIRED", "Cette course n'est plus disponible : aucun chauffeur n'a pu la prendre à temps.");
      // D-003 : un chauffeur ne prend pas sa propre course (même compte ou même téléphone).
      // Comparaison en E.164 (numéros étrangers acceptés, D-030) ; repli sur les 9 derniers chiffres si l'indicatif manque.
      if (ride.userId === driverUid || samePhone(ride.phone, driver.phone)) {
        fail(403, "OWN_RIDE", "Vous ne pouvez pas accepter votre propre course.");
      }
      // Fenêtre de partage de position (lot M3b) : départ − 60 min, calculée ici par le serveur
      // quel que soit le format de `reservationDate`. Une date admin modifiée ensuite hors de ce
      // chemin ne la met pas à jour : acceptable.
      const opens = trackingOpensAtFor(ride.reservationDate, now.toMillis());
      opensAtFallback = opens.fallback;
      changes = {
        driverId: driverUid,
        driverAcceptedAt: now,
        trackingOpensAt: opens.opensAt,
        status: "assigned",
        commissionRate: COMMISSION_RATE,
        ...sharesFor(ride.prix),
        updatedAt: now,
      };
    } else {
      if (ride.driverId !== driverUid) fail(403, "NOT_YOUR_RIDE", "Cette course ne vous est pas attribuée.");
      if (action === "en_route" || action === "arrived") {
        // Étapes horodatées, sans nouveau statut (lot M3d) : la course reste `assigned`.
        if (ride.status !== "assigned") fail(409, "BAD_STATE", "La course n'est pas dans le bon état.");
        const field = action === "en_route" ? "driverEnRouteAt" : "driverArrivedAt";
        if (action === "en_route" && ride.driverArrivedAt) {
          fail(409, "BAD_STATE", "Vous avez déjà signalé votre arrivée.");
        }
        // Appel répété (double appui, réessai réseau) : réponse 200 sans écriture, audit ni notification.
        if (ride[field]) return { status: ride.status as string };
        // Même limite pour « arrivé » (date de départ illisible : acceptée).
        const departure = departureOf(ride.reservationDate);
        if (departure && departure.getTime() - now.toMillis() > EN_ROUTE_MAX_LEAD_MINUTES * 60_000) {
          fail(409, "TOO_EARLY", "Trop tôt : la course part dans plus de 3 h.");
        }
        changes = { [field]: now, updatedAt: now };
        if (action === "en_route" && isEnRouteOpeningTracking() && !isTrackingWindowOpen(ride, now.toMillis())) {
          changes.trackingOpensAt = now;
          openedEarly = true;
        }
      } else if (action === "start") {
        if (ride.status !== "assigned") fail(409, "BAD_STATE", "La course n'est pas dans le bon état.");
        changes = { status: "in_progress", driverStartedAt: now, updatedAt: now };
      } else if (action === "complete") {
        if (ride.status !== "assigned" && ride.status !== "in_progress") {
          fail(409, "BAD_STATE", "La course n'est pas dans le bon état.");
        }
        changes = { status: "completed_by_driver", driverCompletedAt: now, updatedAt: now };
      } else {
        if (ride.status !== "assigned") {
          fail(409, "BAD_STATE", "Une course déjà démarrée doit être annulée par l'admin.");
        }
        const text = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
        if (!text) fail(400, "REASON_REQUIRED", "Indiquez le motif de la libération.");
        // Le motif reste dans le journal d'audit : le passager lit sa réservation.
        changes = {
          driverId: null,
          driverAcceptedAt: null,
          driverEnRouteAt: null,
          driverArrivedAt: null,
          status: "awaiting_driver",
          driverReleaseReason: FieldValue.delete(),
          commissionRate: FieldValue.delete(),
          platformShareCents: FieldValue.delete(),
          driverShareCents: FieldValue.delete(),
          updatedAt: now,
        };
      }
    }

    tx.update(rideRef, changes!);
    const finalRide: DocumentData = { ...ride };
    for (const [k, v] of Object.entries(changes!)) {
      if (v instanceof FieldValue) delete finalRide[k];
      else finalRide[k] = v;
    }
    syncRidePoolInTx(tx, id, finalRide);
    syncDriverHistoryInTx(tx, id, ride, finalRide);
    syncRideTrackingInTx(tx, id, ride, finalRide);
    audit(tx, {
      actorUid: driverUid,
      actorRole: "driver",
      action: `ride.${action}`,
      bookingId: id,
      ...(action === "release" ? { details: { reason: String(reason).trim().slice(0, 500) } } : {}),
      // Date de départ absente ou illisible : partage ouvert tout de suite, journalisé.
      ...(action === "accept" && opensAtFallback ? { details: { trackingOpensAtFallback: true } } : {}),
      // « En route » a avancé l'ouverture du partage de position (EN_ROUTE_OPENS_TRACKING).
      ...(openedEarly ? { details: { trackingOpenedEarly: true } } : {}),
    });
    committed = { ride: finalRide, at: now };
    return { status: finalRide.status as string };
  });
  } catch (err) {
    // D-038 : tentative d'acceptation d'une course échue -> refus, puis annulation automatique (sans frais).
    if (err instanceof RideActionError && err.code === "EXPIRED") {
      const { expireRideIfDue } = await import("@/lib/client/expire");
      await expireRideIfDue(id);
    }
    throw err;
  }

  // Après la validation de la transaction : les notifications n'altèrent jamais la réponse.
  if (committed) {
    const { ride, at } = committed as { ride: DocumentData; at: Timestamp };
    if (action === "accept") await notifyRideStatus("ride_accepted", id, ride, at);
    else if (action === "en_route") await notifyRideStatus("ride_en_route", id, ride, at);
    else if (action === "arrived") await notifyRideStatus("ride_arrived", id, ride, at);
    else if (action === "start") await notifyRideStatus("ride_started", id, ride, at);
    else if (action === "complete") await notifyRideStatus("ride_completed", id, ride, at);
    else await notifyRideAvailable(id, { excludeUids: [driverUid] });
  }
  return result;
}

// Paiement encore actif : annuler ou supprimer la course sans libérer l'empreinte ni
// rembourser le portefeuille laisserait le client débité. L'empreinte se libère par
// « Annuler le hold » (cancel-payment) ; le portefeuille par « Ajuster le solde ».
const ACTIVE_PAYMENT = new Set(["authorized", "paid_wallet", "captured"]);

// Changement de statut par l'admin (boutons de la liste des réservations).
export const ADMIN_STATUSES = new Set(["pending", "confirmed", "completed", "cancelled"]);

export async function adminSetBookingStatus(
  adminUid: string,
  bookingId: unknown,
  status: unknown,
  refundConfirmed = false
): Promise<void> {
  if (typeof bookingId !== "string" || !BOOKING_ID_RE.test(bookingId)) {
    fail(400, "INVALID_BOOKING", "Réservation invalide.");
  }
  if (typeof status !== "string" || !ADMIN_STATUSES.has(status)) {
    fail(400, "INVALID_STATUS", "Statut non autorisé.");
  }
  const db = getAdminFirestore();
  const ref = db.collection("bookings").doc(bookingId as string);
  let cancelled: { driverUid: string; booking: DocumentData } | null = null;
  let clientCancelled: DocumentData | null = null;
  await db.runTransaction(async (tx) => {
    cancelled = null; // nouvelle tentative après contention : repartir de zéro
    clientCancelled = null;
    const snap = await tx.get(ref);
    const b = snap.data();
    if (!b) return fail(404, "NOT_FOUND", "Réservation introuvable.");
    if (status === "cancelled" && b.paymentStatus === "authorized") {
      fail(409, "HOLD_ACTIVE", "Paiement par carte en attente : utilisez « Annuler le hold » dans la fiche de la réservation.");
    }
    // Course déjà payée (portefeuille, carte encaissée) : l'admin confirme avoir remboursé.
    if (status === "cancelled" && ACTIVE_PAYMENT.has(b.paymentStatus) && !refundConfirmed) {
      fail(
        409,
        "REFUND_REQUIRED",
        "Course déjà payée : remboursez le client (Portefeuilles → Ajuster le solde, ou remboursement Stripe), puis confirmez l'annulation."
      );
    }
    const changes = { status, updatedAt: Timestamp.now() };
    tx.update(ref, changes);
    syncRidePoolInTx(tx, ref.id, { ...b, ...changes });
    syncDriverHistoryInTx(tx, ref.id, b, { ...b, ...changes });
    syncRideTrackingInTx(tx, ref.id, b, { ...b, ...changes });
    const driverUid = driverCancellationOf(b, { ...b, ...changes });
    if (driverUid) cancelled = { driverUid, booking: { ...b, ...changes } };
    if (status === "cancelled" && b.status !== "cancelled") clientCancelled = { ...b, ...changes };
    audit(tx, {
      actorUid: adminUid,
      actorRole: "admin",
      action: "booking.status",
      bookingId: ref.id,
      details: { from: b.status ?? null, to: status, paymentStatus: b.paymentStatus ?? null, refundConfirmed },
    });
  });
  // Après la validation : la notification n'altère jamais la réponse (lot M3f).
  if (cancelled) {
    const c = cancelled as { driverUid: string; booking: DocumentData };
    await notifyDriverRideCancelled(bookingId as string, c.driverUid, c.booking);
  }
  // M4a : le client de l'appli est prévenu de l'annulation (aucun effet pour un compte sans appareil).
  if (clientCancelled) await notifyClientRideCancelled(bookingId as string, clientCancelled as DocumentData);
}

export async function adminDeleteBooking(adminUid: string, bookingId: unknown): Promise<void> {
  if (typeof bookingId !== "string" || !BOOKING_ID_RE.test(bookingId)) {
    fail(400, "INVALID_BOOKING", "Réservation invalide.");
  }
  const db = getAdminFirestore();
  const ref = db.collection("bookings").doc(bookingId as string);
  let cancelled: { driverUid: string; booking: DocumentData } | null = null;
  await db.runTransaction(async (tx) => {
    cancelled = null; // nouvelle tentative après contention : repartir de zéro
    const b = (await tx.get(ref)).data();
    if (!b) return;
    if (ACTIVE_PAYMENT.has(b.paymentStatus)) {
      fail(409, "PAYMENT_ACTIVE", "Paiement actif : annulez ou remboursez avant de supprimer la réservation.");
    }
    tx.delete(ref);
    syncRidePoolInTx(tx, ref.id, undefined);
    syncDriverHistoryInTx(tx, ref.id, b, undefined);
    syncRideTrackingInTx(tx, ref.id, b, undefined);
    const driverUid = driverCancellationOf(b, undefined);
    if (driverUid) cancelled = { driverUid, booking: b };
    audit(tx, {
      actorUid: adminUid,
      actorRole: "admin",
      action: "booking.delete",
      bookingId: ref.id,
      details: { status: b.status ?? null, paymentStatus: b.paymentStatus ?? null, prix: b.prix ?? null },
    });
  });
  if (cancelled) {
    const c = cancelled as { driverUid: string; booking: DocumentData };
    await notifyDriverRideCancelled(bookingId as string, c.driverUid, c.booking);
  }
}
