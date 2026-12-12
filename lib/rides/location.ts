import { FieldValue, Timestamp, type DocumentData, type Transaction } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";

// Position du chauffeur pendant la course (lot M3b, D-023).
// `rideLocations/{bookingId}` est écrite par l'appli du chauffeur assigné (règles
// Firestore strictes) ; tout le reste — effacement, itinéraire — passe par le serveur.
// Aucune position n'est conservée une fois la course terminée.

export const RIDE_LOCATIONS = "rideLocations";

// Statuts pendant lesquels la position est partagée.
export const TRACKED_STATUSES = new Set(["assigned", "in_progress"]);

// Au-delà, un document est considéré comme abandonné (le chauffeur envoie un signe de
// vie au moins toutes les 30 s).
export const STALE_LOCATION_MS = 60 * 60 * 1000;

// Champs de la course qui servent au suivi : supprimés avec la position.
export const TRACKING_BOOKING_FIELDS = ["trackingRoute", "trackingRouteLock"] as const;

export function isTrackedBooking(b: DocumentData | undefined): boolean {
  return !!b && typeof b.status === "string" && TRACKED_STATUSES.has(b.status) && typeof b.driverId === "string" && b.driverId !== "";
}

// Champs de suivi à effacer sur la course (null : rien à faire).
// - `trackingRoute` : dès que la course n'est plus suivie ou change de chauffeur ;
// - `trackingRouteLock` (plafond de calculs, valable pour TOUTE la course) : conservé tant que
//   la course peut encore être suivie (y compris repassée en attente d'un chauffeur) ;
//   effacé quand elle est terminée, annulée ou supprimée.
export function trackingFieldsToClear(after: DocumentData, driverChanged: boolean): Record<string, FieldValue> | null {
  const out: Record<string, FieldValue> = {};
  if (after.trackingRoute !== undefined && (!isTrackedBooking(after) || driverChanged)) out.trackingRoute = FieldValue.delete();
  const reusable = isTrackedBooking(after) || after.status === "awaiting_driver";
  if (after.trackingRouteLock !== undefined && !reusable) out.trackingRouteLock = FieldValue.delete();
  return Object.keys(out).length > 0 ? out : null;
}

// À appeler dans la transaction qui modifie la course, avec son état FINAL (`after`,
// undefined si la course est supprimée). `before` est l'état précédent quand on le
// connaît (undefined pour une resynchronisation à partir de l'état courant).
// Efface la position si la course n'est plus suivie ou change de chauffeur, et les champs
// de suivi selon trackingFieldsToClear.
export function syncRideTrackingInTx(
  tx: Transaction,
  bookingId: string,
  before: DocumentData | undefined,
  after: DocumentData | undefined
) {
  const db = getAdminFirestore();
  const driverChanged =
    before !== undefined && after !== undefined && (before.driverId ?? null) !== (after.driverId ?? null);
  if (isTrackedBooking(after) && !driverChanged) return;
  tx.delete(db.collection(RIDE_LOCATIONS).doc(bookingId));
  const clear = after ? trackingFieldsToClear(after, driverChanged) : null;
  if (clear) tx.update(db.collection("bookings").doc(bookingId), clear);
}

// Filet quotidien : efface les positions dont la course n'est plus suivie (transition
// décidée par le webhook Stripe, qui n'efface pas lui-même), dont le chauffeur n'est plus
// le chauffeur assigné, ou plus anciennes que STALE_LOCATION_MS ; efface aussi les
// itinéraires restés sur des courses qui ne sont plus suivies.
export async function purgeStaleRideLocations(now: Date = new Date()): Promise<{ locations: number; routes: number }> {
  const db = getAdminFirestore();
  let locations = 0;
  let routes = 0;

  const snap = await db.collection(RIDE_LOCATIONS).get();
  for (const doc of snap.docs) {
    const loc = doc.data();
    const ts = loc.ts instanceof Timestamp ? loc.ts.toMillis() : 0;
    const stale = now.getTime() - ts > STALE_LOCATION_MS;
    await db.runTransaction(async (tx) => {
      const [locSnap, bookingSnap] = await Promise.all([tx.get(doc.ref), tx.get(db.collection("bookings").doc(doc.id))]);
      if (!locSnap.exists) return;
      const b = bookingSnap.data();
      const mismatch = !isTrackedBooking(b) || b!.driverId !== locSnap.data()!.driverId;
      if (!mismatch && !stale) return;
      tx.delete(doc.ref);
      const clear = b ? trackingFieldsToClear(b, false) : null;
      if (clear) {
        tx.update(bookingSnap.ref, clear);
        routes += 1;
      }
      locations += 1;
    });
  }

  // Itinéraires et verrous orphelins (position absente, course terminée entre-temps).
  // Le verrou accompagne toujours un itinéraire calculé : il sert de point d'entrée de la requête.
  const withLock = await db.collection("bookings").where("trackingRouteLock.count", ">=", 1).get();
  for (const d of withLock.docs) {
    await db.runTransaction(async (tx) => {
      const b = (await tx.get(d.ref)).data();
      const clear = b ? trackingFieldsToClear(b, false) : null;
      if (!clear) return;
      tx.update(d.ref, clear);
      routes += 1;
    });
  }
  return { locations, routes };
}

// Suppression de compte : toute position écrite par ce chauffeur.
export async function deleteDriverLocations(uid: string): Promise<number> {
  const db = getAdminFirestore();
  const snap = await db.collection(RIDE_LOCATIONS).where("driverId", "==", uid).get();
  for (let i = 0; i < snap.docs.length; i += 400) {
    const batch = db.batch();
    for (const d of snap.docs.slice(i, i + 400)) batch.delete(d.ref);
    await batch.commit();
  }
  return snap.size;
}
