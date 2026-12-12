import { FieldValue, Timestamp, type DocumentData, type Transaction } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { parseReservationDate } from "@/lib/pricing/time";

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
export const TRACKING_BOOKING_FIELDS = ["trackingRoute", "trackingRouteLock", "trackingOpensAt"] as const;

// Le partage de position s'ouvre 60 min avant le départ d'une course réservée à l'avance.
export const TRACKING_LEAD_MINUTES = 60;

// Lot M3d : « En route » n'est accepté que dans les 3 h précédant le départ.
export const EN_ROUTE_MAX_LEAD_MINUTES = 180;

// Décision de Fayssal attendue : « En route » avant la fenêtre de 60 min ouvre-t-il le partage
// de position ? Défaut protecteur : non. Les deux branches sont testées ; la valeur n'est
// modifiable que par l'injecteur ci-dessous, qui refuse de s'exécuter hors des tests.
export const EN_ROUTE_OPENS_TRACKING = false;
let enRouteOpensTracking = EN_ROUTE_OPENS_TRACKING;
export const isEnRouteOpeningTracking = (): boolean => enRouteOpensTracking;
export function setEnRouteOpensTrackingForTests(value: boolean): void {
  if (process.env.NODE_ENV !== "test") throw new Error("Réservé aux tests.");
  enRouteOpensTracking = value;
}

// Heure de départ d'une course, quel que soit le format de `reservationDate` (null si illisible).
export function departureOf(reservationDate: unknown): Date | null {
  const d = reservationDate instanceof Timestamp ? reservationDate.toDate() : parseReservationDate(reservationDate);
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

// `trackingOpensAt` = départ − 60 min, écrit par le SERVEUR dans la transaction d'acceptation,
// quel que soit le format de `reservationDate` (Timestamp, Date, ISO ou heure murale de Paris).
// Date absente ou illisible : ouvert tout de suite (`fallback`, à journaliser).
// Si l'admin modifie ensuite la date d'une course déjà assignée (hors de ce chemin), la valeur
// reste celle de l'acceptation : acceptable.
export function trackingOpensAtFor(reservationDate: unknown, nowMs: number = Date.now()): { opensAt: Timestamp; fallback: boolean } {
  const departure = departureOf(reservationDate);
  if (!departure) return { opensAt: Timestamp.fromMillis(nowMs), fallback: true };
  return { opensAt: Timestamp.fromMillis(departure.getTime() - TRACKING_LEAD_MINUTES * 60_000), fallback: false };
}

// Fenêtre de partage ouverte ? Même logique que la règle Firestore `leadOk()` :
// course démarrée -> oui ; `trackingOpensAt` -> comparaison ; sinon (courses assignées avant
// ce lot) ancienne logique sur `reservationDate` Timestamp, sinon ouvert.
export function isTrackingWindowOpen(b: DocumentData, nowMs: number = Date.now()): boolean {
  if (b.status === "in_progress") return true;
  if (b.trackingOpensAt instanceof Timestamp) return nowMs >= b.trackingOpensAt.toMillis();
  if (b.reservationDate instanceof Timestamp) return nowMs >= b.reservationDate.toMillis() - TRACKING_LEAD_MINUTES * 60_000;
  return true;
}

export function isTrackedBooking(b: DocumentData | undefined): boolean {
  return !!b && typeof b.status === "string" && TRACKED_STATUSES.has(b.status) && typeof b.driverId === "string" && b.driverId !== "";
}

// Champs de suivi à effacer sur la course (null : rien à faire).
// - `trackingRoute` : dès que la course n'est plus suivie ou change de chauffeur ;
// - `trackingRouteLock` (plafond de calculs, valable pour TOUTE la course) : conservé tant que
//   la course peut encore être suivie (y compris repassée en attente d'un chauffeur) ;
//   effacé quand elle est terminée, annulée ou supprimée.
// - `trackingOpensAt` (fenêtre de partage, posée à l'acceptation) : effacé quand la course n'est
//   plus suivie, ou quand le chauffeur change SANS que la valeur ait été réécrite (valeur héritée).
export function trackingFieldsToClear(
  after: DocumentData,
  driverChanged: boolean,
  before?: DocumentData
): Record<string, FieldValue> | null {
  const out: Record<string, FieldValue> = {};
  if (after.trackingRoute !== undefined && (!isTrackedBooking(after) || driverChanged)) out.trackingRoute = FieldValue.delete();
  const opens = after.trackingOpensAt;
  const inherited = opens instanceof Timestamp && before?.trackingOpensAt instanceof Timestamp && opens.isEqual(before.trackingOpensAt);
  if (opens !== undefined && (!isTrackedBooking(after) || (driverChanged && inherited))) out.trackingOpensAt = FieldValue.delete();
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
  const clear = after ? trackingFieldsToClear(after, driverChanged, before) : null;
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
