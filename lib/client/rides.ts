import { Timestamp, type DocumentData } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { asTimestamp } from "@/lib/rides/pool";
import { rideStep } from "@/lib/rides/steps";
import { isTrackedBooking, isTrackingWindowOpen, RIDE_LOCATIONS } from "@/lib/rides/location";
import { computeEta, decodePolyline, isStale } from "@/lib/rides/tracking";
import { fail } from "@/lib/client/route";
import { toE164 } from "@/lib/phone/e164";
import { expireRideIfDue, expiryDeadlineMs } from "@/lib/client/expire";

// Lecture des courses du client (lot M4a). Toujours filtrée par le compte du jeton : une course
// d'un autre compte est indiscernable d'une course inexistante (404).

export type ClientRideStatus = "searching" | "accepted" | "driver_en_route" | "driver_arrived" | "in_progress" | "completed" | "cancelled";
export type ClientPaymentState = "authorized" | "card_saved" | "paid" | "released" | "failed" | "action_required" | "unknown";

const BOOKING_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
// Les identifiants du type __x__ sont réservés par Firestore (erreur 500 à la lecture) : refusés comme inconnus.
export const RESERVED_ID_RE = /^__.*__$/;
export const validBookingId = (id: unknown): string =>
  typeof id === "string" && BOOKING_ID_RE.test(id) && !RESERVED_ID_RE.test(id) ? id : fail(404, "not_found", "Course introuvable.");

const HIDDEN_STATUSES = new Set(["devis"]);

export function clientStatusOf(b: DocumentData): ClientRideStatus | null {
  const s = typeof b.status === "string" ? b.status : "";
  if (HIDDEN_STATUSES.has(s)) return null;
  if (s === "cancelled") return "cancelled";
  if (s === "completed" || s === "completed_by_driver") return "completed";
  // Paiement refusé ou libéré sans course terminée : la course n'aura pas lieu.
  if (b.paymentStatus === "failed" || b.paymentStatus === "released") return "cancelled";
  const step = rideStep(b);
  if (step === "in_progress") return "in_progress";
  if (step === "arrived") return "driver_arrived";
  if (step === "en_route") return "driver_en_route";
  if (step === "accepted") return "accepted";
  return "searching";
}

export function paymentStateOf(b: DocumentData): ClientPaymentState {
  switch (b.paymentStatus) {
    case "authorized": return "authorized";
    case "card_saved":
    case "hold_in_progress": return "card_saved";
    case "captured":
    case "paid_wallet": return "paid";
    case "released": return "released";
    case "failed": return "failed";
    case "action_required": return "action_required";
    default: return "unknown";
  }
}

const iso = (v: unknown): string | null => asTimestamp(v)?.toDate().toISOString() ?? null;
const cents = (euros: unknown): number | null => (typeof euros === "number" && Number.isFinite(euros) ? Math.round(euros * 100) : null);

const LIST_SCAN_MAX = 500;
const finalStates = new Set<ClientRideStatus>(["completed", "cancelled"]);

function summaryOf(id: string, b: DocumentData, status: ClientRideStatus, rated: boolean) {
  return {
    id,
    reservationId: typeof b.reservationId === "string" ? b.reservationId : id.slice(0, 8),
    status,
    depart: typeof b.depart === "string" ? b.depart : "",
    arrivee: typeof b.arrivee === "string" ? b.arrivee : "",
    departureAt: iso(b.reservationDate),
    totalCents: cents(b.prix),
    paymentState: paymentStateOf(b),
    cancellationFeeCents: typeof b.cancellation?.feeCents === "number" ? b.cancellation.feeCents : null,
    rated,
  };
}

const sortKey = (b: DocumentData): number => asTimestamp(b.reservationDate)?.toMillis() ?? asTimestamp(b.createdAt)?.toMillis() ?? 0;

export async function listRides(uid: string, scope: string | null, limitRaw: string | null, cursorRaw: string | null) {
  if (scope !== "upcoming" && scope !== "past") return fail(400, "invalid_request", "Paramètre scope : upcoming ou past.");
  const limit = limitRaw === null ? 20 : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return fail(400, "invalid_request", "Paramètre limit invalide (1 à 50).");
  const offset = cursorRaw === null || cursorRaw === "" ? 0 : Number(cursorRaw);
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) return fail(400, "invalid_request", "Curseur invalide.");

  const db = getAdminFirestore();
  // Lecture bornée : les 500 courses les plus récentes du compte au plus.
  const snap = await db.collection("bookings").where("userId", "==", uid).orderBy("createdAt", "desc").limit(LIST_SCAN_MAX).get();
  const rows: Array<{ id: string; b: DocumentData; status: ClientRideStatus }> = [];
  // D-038 : une course sans chauffeur échue est annulée à la lecture (au plus 10 par appel), puis relue.
  const nowMs = Date.now();
  const docs = [...snap.docs];
  let budget = 10;
  for (let i = 0; i < docs.length && budget > 0; i++) {
    const cur = docs[i]!;
    if (expiryDeadlineMs(cur.data()) !== null && (expiryDeadlineMs(cur.data()) as number) <= nowMs) {
      budget -= 1;
      if (await expireRideIfDue(cur.id, new Date(nowMs), cur.data())) docs[i] = await cur.ref.get() as typeof cur;
    }
  }
  for (const d of docs) {
    const b = d.data()!;
    const status = clientStatusOf(b);
    if (!status) continue;
    if ((scope === "past") === finalStates.has(status)) rows.push({ id: d.id, b, status });
  }
  rows.sort((a, c) => (scope === "upcoming" ? sortKey(a.b) - sortKey(c.b) : sortKey(c.b) - sortKey(a.b)));
  const page = rows.slice(offset, offset + limit);
  const rated = await Promise.all(page.map(async (r) => (r.status === "completed" ? (await db.collection("ratings").doc(r.id).get()).exists : false)));
  return {
    rides: page.map((r, i) => summaryOf(r.id, r.b, r.status, rated[i])),
    nextCursor: offset + limit < rows.length ? String(offset + limit) : null,
  };
}

// Course du compte, ou 404.
export async function ownBooking(uid: string, id: unknown): Promise<{ id: string; b: DocumentData }> {
  const bookingId = validBookingId(id);
  const snap = await getAdminFirestore().collection("bookings").doc(bookingId).get();
  const b = snap.data();
  if (!b || b.userId !== uid || !clientStatusOf(b)) return fail(404, "not_found", "Course introuvable.");
  return { id: bookingId, b };
}

const ACTIVE_STATES = new Set<ClientRideStatus>(["accepted", "driver_en_route", "driver_arrived", "in_progress"]);

// Le numéro réel n'est donné qu'à partir de « en route », ou quand la fenêtre de suivi est ouverte.
const PHONE_STATES = new Set<ClientRideStatus>(["driver_en_route", "driver_arrived", "in_progress"]);

async function driverCard(b: DocumentData, status: ClientRideStatus, nowMs: number) {
  const driverId = typeof b.driverId === "string" && b.driverId ? b.driverId : null;
  if (!driverId || status === "cancelled" || status === "searching") return null;
  const d = (await getAdminFirestore().collection("drivers").doc(driverId).get()).data();
  if (!d || d.status === "deleted") return null;
  const photo = typeof d.photoUrl === "string" && d.photoUrl.startsWith("https://") ? d.photoUrl : null;
  // Note publiée (D-036) : jamais avant 10 notes ; le nombre est déjà arrondi à la dizaine (« 10+ »).
  const r = d.rating as DocumentData | undefined;
  const rating =
    r && typeof r.average === "number" && Number.isFinite(r.average) && r.average >= 1 && r.average <= 5 && typeof r.count === "number" && r.count >= 10
      ? { average: Math.round(r.average * 10) / 10, count: Math.floor(r.count / 10) * 10 }
      : null;
  return {
    firstName: typeof d.firstName === "string" ? d.firstName.trim().slice(0, 60) : "",
    photoUrl: photo,
    moto: {
      brand: String(d.moto?.brand ?? ""),
      model: String(d.moto?.model ?? ""),
      color: String(d.moto?.color ?? ""),
      plate: String(d.moto?.plate ?? ""),
    },
    ...(rating ? { rating } : {}),
    // Numéro réel en v1 (D-028) : course active ET (chauffeur en route ou fenêtre de suivi ouverte).
    ...(ACTIVE_STATES.has(status) && (PHONE_STATES.has(status) || isTrackingWindowOpen(b, nowMs)) && toE164(d.phone) ? { phone: toE164(d.phone) as string } : {}),
  };
}

// Position et heure d'arrivée : mêmes conditions que la règle Firestore de `rideLocations`
// (course suivie, fenêtre de partage ouverte, position du chauffeur actuellement assigné).
export async function trackingOf(id: string, b: DocumentData, nowMs: number = Date.now()) {
  if (!isTrackedBooking(b) || !isTrackingWindowOpen(b, nowMs)) return null;
  const loc = (await getAdminFirestore().collection(RIDE_LOCATIONS).doc(id).get()).data();
  const phase = b.status === "assigned" ? "pickup" : "dropoff";
  const r = b.trackingRoute;
  const route =
    r && r.phase === phase && typeof r.polyline === "string"
      ? {
          phase,
          polyline: r.polyline as string,
          distanceMeters: Number(r.distanceMeters),
          durationSeconds: Number(r.durationSeconds),
          computedAt: r.computedAt instanceof Timestamp ? r.computedAt.toMillis() : Number(r.computedAt) || 0,
        }
      : null;
  const valid = loc && loc.driverId === b.driverId && typeof loc.lat === "number" && typeof loc.lng === "number";
  if (!valid) return { position: null, eta: null, route };
  const ts = loc.ts instanceof Timestamp ? loc.ts.toMillis() : 0;
  const position = {
    lat: loc.lat as number,
    lng: loc.lng as number,
    heading: typeof loc.heading === "number" ? loc.heading : null,
    speed: typeof loc.speed === "number" ? loc.speed : null,
    accuracy: typeof loc.accuracy === "number" ? loc.accuracy : null,
    updatedAt: ts ? new Date(ts).toISOString() : null,
    stale: isStale(nowMs - ts),
  };
  const target = phase === "pickup" ? b.departCoords : b.arriveeCoords;
  const destination = target && typeof target.lat === "number" && typeof target.lng === "number" ? { lat: target.lat as number, lng: target.lng as number } : null;
  const points = route ? decodePolyline(route.polyline) : [];
  const eta = computeEta({
    position,
    route: route && points.length >= 2 ? { points, distanceMeters: route.distanceMeters, durationSeconds: route.durationSeconds } : null,
    destination,
    smoothedSpeed: { value: null, samples: 0 },
    nowMs,
  });
  return {
    position,
    eta: eta ? { arrivalAt: new Date(eta.arrivalMs).toISOString(), remainingMeters: Math.round(eta.remainingMeters), approximate: eta.approximate, phase } : null,
    route,
  };
}

export async function rideDetail(uid: string, idRaw: unknown, nowMs: number = Date.now()) {
  let own = await ownBooking(uid, idRaw);
  // D-038 : course sans chauffeur échue -> annulée automatiquement avant la lecture.
  if (await expireRideIfDue(own.id, new Date(nowMs), own.b)) own = await ownBooking(uid, own.id);
  const { id, b } = own;
  const status = clientStatusOf(b) as ClientRideStatus;
  const db = getAdminFirestore();
  const [driver, ratingSnap] = await Promise.all([driverCard(b, status, nowMs), status === "completed" ? db.collection("ratings").doc(id).get() : Promise.resolve(null)]);
  const tracking = ACTIVE_STATES.has(status) ? await trackingOf(id, b, nowMs) : null;
  const stars = ratingSnap?.data()?.stars;
  const c = b.cancellation as DocumentData | undefined;
  return {
    ride: {
      ...summaryOf(id, b, status, typeof stars === "number"),
      departCoords: b.departCoords ?? null,
      arriveeCoords: b.arriveeCoords ?? null,
      createdAt: iso(b.createdAt),
      note: typeof b.notes === "string" ? b.notes : null,
      luggage: typeof b.luggage === "number" ? b.luggage : null,
      capturedCents: cents(b.amountCaptured),
      cancellation: c
        ? { by: c.by ?? null, at: iso(c.at), feeCents: typeof c.feeCents === "number" ? c.feeCents : 0, rule: c.rule ?? null, paymentOutcome: c.paymentOutcome ?? null }
        : null,
      rating: typeof stars === "number" ? { stars } : null,
      steps: {
        acceptedAt: iso(b.driverAcceptedAt),
        enRouteAt: iso(b.driverEnRouteAt),
        arrivedAt: iso(b.driverArrivedAt),
        startedAt: iso(b.driverStartedAt),
        completedAt: iso(b.driverCompletedAt),
      },
    },
    driver,
    tracking,
    shareActive: typeof b.shareId === "string" && !finalStates.has(status),
  };
}
