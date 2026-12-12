import { Timestamp, type DocumentData } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { isTrackedBooking, isTrackingWindowOpen, RIDE_LOCATIONS } from "@/lib/rides/location";
import { decodePolyline, distanceToPolyline, OFF_ROUTE_M } from "@/lib/rides/tracking";

// Itinéraire du suivi de course (lot M3b). Calculé par le SERVEUR (clé Google Routes
// côté serveur uniquement, jamais exposée), mis en cache sur la course
// (`bookings/{id}.trackingRoute`) et lu par le client avec la course. Garde-fous :
// l'appelant est le client de la course (ou un admin), la course est suivie, une
// position existe, au plus 1 calcul par minute et 20 par course ; chaque calcul est journalisé.

export class TrackingRouteError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "TrackingRouteError";
  }
}
const fail = (status: number, code: string, message: string): never => {
  throw new TrackingRouteError(status, code, message);
};

const BOOKING_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
export const MIN_INTERVAL_MS = 60_000; // 1 calcul par minute et par course
export const MAX_COMPUTATIONS = 20; // par course
export const MAX_POSITION_AGE_MS = 2 * 60_000; // position plus ancienne : pas de calcul
const MAX_POLYLINE_CHARS = 100_000;
const MAX_ADDRESS_CHARS = 500;
const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const ROUTES_TIMEOUT_MS = 8000;

export type TrackingPhase = "pickup" | "dropoff";

export interface TrackingRoute {
  phase: TrackingPhase;
  polyline: string;
  distanceMeters: number;
  durationSeconds: number;
  computedAt: number; // millisecondes
  count: number;
}

const toPublic = (r: DocumentData): TrackingRoute => ({
  phase: r.phase,
  polyline: r.polyline,
  distanceMeters: r.distanceMeters,
  durationSeconds: r.durationSeconds,
  computedAt: r.computedAt instanceof Timestamp ? r.computedAt.toMillis() : Number(r.computedAt) || 0,
  count: r.count,
});

const isValidCachedRoute = (r: DocumentData | undefined): r is DocumentData =>
  !!r && (r.phase === "pickup" || r.phase === "dropoff") && typeof r.polyline === "string" && r.polyline.length > 0;

interface Plan {
  origin: { lat: number; lng: number };
  destination: string;
  phase: TrackingPhase;
  driverId: string;
  count: number;
}

// Appel Routes API (computeRoutes). Retourne null si la clé ou la réponse est inutilisable.
async function callRoutesApi(
  key: string,
  origin: { lat: number; lng: number },
  destination: string,
  travelMode: "TWO_WHEELER" | "DRIVE"
): Promise<{ polyline: string; distanceMeters: number; durationSeconds: number } | null> {
  let res: Response;
  try {
    res = await fetch(ROUTES_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": key,
        "x-goog-fieldmask": "routes.polyline.encodedPolyline,routes.distanceMeters,routes.duration",
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
        destination: { address: destination },
        travelMode,
        routingPreference: "TRAFFIC_AWARE",
        languageCode: "fr-FR",
        regionCode: "FR",
        units: "METRIC",
      }),
      signal: AbortSignal.timeout(ROUTES_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const json = (await res.json().catch(() => null)) as {
    routes?: Array<{ polyline?: { encodedPolyline?: unknown }; distanceMeters?: unknown; duration?: unknown }>;
  } | null;
  const r = json?.routes?.[0];
  const polyline = r?.polyline?.encodedPolyline;
  const distanceMeters = r?.distanceMeters;
  const duration = typeof r?.duration === "string" ? /^(\d+(?:\.\d+)?)s$/.exec(r.duration) : null;
  if (
    typeof polyline !== "string" ||
    polyline.length === 0 ||
    polyline.length > MAX_POLYLINE_CHARS ||
    typeof distanceMeters !== "number" ||
    !Number.isFinite(distanceMeters) ||
    distanceMeters <= 0 ||
    !duration
  ) {
    return null;
  }
  const durationSeconds = Math.round(Number(duration[1]));
  if (!(durationSeconds > 0) || decodePolyline(polyline).length < 2) return null;
  return { polyline, distanceMeters: Math.round(distanceMeters), durationSeconds };
}

// `callerUid` vient du jeton vérifié par la route, jamais du corps de la requête.
export async function getOrComputeTrackingRoute(
  callerUid: string,
  bookingId: unknown,
  reroute: boolean
): Promise<{ route: TrackingRoute; cached: boolean }> {
  if (typeof bookingId !== "string" || !BOOKING_ID_RE.test(bookingId)) {
    return fail(400, "INVALID_BOOKING", "Course invalide.");
  }
  const id = bookingId;
  const db = getAdminFirestore();
  const bookingRef = db.collection("bookings").doc(id);

  // 1. Contrôles et réservation du calcul (le verrou compte même si l'appel échoue :
  //    le budget Google est protégé contre les rafales et les relances).
  const decision = await db.runTransaction(async (tx) => {
    const [bookingSnap, locSnap, callerSnap] = await Promise.all([
      tx.get(bookingRef),
      tx.get(db.collection(RIDE_LOCATIONS).doc(id)),
      tx.get(db.collection("users").doc(callerUid)),
    ]);
    const b = bookingSnap.data();
    if (!b) return fail(404, "NOT_FOUND", "Cette course n'existe plus.");
    const isAdmin = callerSnap.data()?.isAdmin === true;
    if (b.userId !== callerUid && !isAdmin) return fail(403, "NOT_YOUR_RIDE", "Cette course n'est pas la vôtre.");
    if (!isTrackedBooking(b)) return fail(409, "NOT_TRACKED", "Cette course n'est pas en cours de suivi.");
    if (!isTrackingWindowOpen(b)) {
      return fail(409, "TRACKING_NOT_OPEN", "Le suivi s'ouvrira environ une heure avant le départ.");
    }
    const loc = locSnap.data();
    const locAgeMs = loc?.ts instanceof Timestamp ? Date.now() - loc.ts.toMillis() : Infinity;
    if (
      !loc ||
      loc.driverId !== b.driverId ||
      typeof loc.lat !== "number" ||
      typeof loc.lng !== "number" ||
      locAgeMs > MAX_POSITION_AGE_MS
    ) {
      return fail(409, "NO_POSITION", "La position du chauffeur n'est pas encore disponible.");
    }
    const phase: TrackingPhase = b.status === "assigned" ? "pickup" : "dropoff";

    const existing = isValidCachedRoute(b.trackingRoute) ? b.trackingRoute : undefined;
    if (existing && existing.phase === phase) {
      if (!reroute) return { kind: "cached" as const, route: toPublic(existing) };
      // Recalcul demandé : justifié seulement si le chauffeur est réellement hors de l'itinéraire.
      const points = decodePolyline(existing.polyline);
      if (points.length >= 2 && distanceToPolyline({ lat: loc.lat, lng: loc.lng }, points) <= OFF_ROUTE_M) {
        return { kind: "cached" as const, route: toPublic(existing) };
      }
    }

    const key = process.env.GOOGLE_ROUTES_API_KEY;
    if (!key) return fail(503, "ROUTES_NOT_CONFIGURED", "Itinéraire indisponible pour le moment.");

    const lock = b.trackingRouteLock as { at?: Timestamp; count?: number } | undefined;
    const lastAt = lock?.at instanceof Timestamp ? lock.at.toMillis() : 0;
    if (Date.now() - lastAt < MIN_INTERVAL_MS) {
      return fail(429, "TOO_FREQUENT", "Itinéraire déjà calculé il y a moins d'une minute.");
    }
    const previousCount = typeof lock?.count === "number" ? lock.count : 0;
    if (previousCount >= MAX_COMPUTATIONS) {
      return fail(429, "ROUTE_LIMIT", "Nombre maximal de calculs d'itinéraire atteint pour cette course.");
    }
    const destination = typeof (phase === "pickup" ? b.depart : b.arrivee) === "string"
      ? String(phase === "pickup" ? b.depart : b.arrivee).trim()
      : "";
    if (!destination || destination.length > MAX_ADDRESS_CHARS) {
      return fail(409, "NO_DESTINATION", "Adresse de destination indisponible.");
    }
    const count = previousCount + 1;
    tx.update(bookingRef, { trackingRouteLock: { at: Timestamp.now(), count } });
    const plan: Plan = { origin: { lat: loc.lat, lng: loc.lng }, destination, phase, driverId: b.driverId, count };
    return { kind: "compute" as const, plan, key, actorRole: isAdmin && b.userId !== callerUid ? "admin" : "client" };
  });

  if (decision.kind === "cached") return { route: decision.route, cached: true };

  // 2. Appel Google, hors transaction.
  const { plan, key, actorRole } = decision;
  let travelMode: "TWO_WHEELER" | "DRIVE" = "TWO_WHEELER";
  let result = await callRoutesApi(key, plan.origin, plan.destination, travelMode);
  if (!result) {
    travelMode = "DRIVE";
    result = await callRoutesApi(key, plan.origin, plan.destination, travelMode);
  }
  if (!result) return fail(502, "ROUTES_FAILED", "Itinéraire indisponible pour le moment.");

  // 3. Écriture : la course doit être toujours suivie, par le même chauffeur, dans la même phase
  //    (sinon un itinéraire resterait sur une course terminée).
  const stored = await db.runTransaction(async (tx) => {
    const b = (await tx.get(bookingRef)).data();
    const samePhase = b && (b.status === "assigned" ? "pickup" : "dropoff") === plan.phase;
    if (!b || !isTrackedBooking(b) || b.driverId !== plan.driverId || !samePhase) {
      return fail(409, "NOT_TRACKED", "Cette course n'est plus en cours de suivi.");
    }
    const computedAt = Timestamp.now();
    tx.update(bookingRef, {
      trackingRoute: {
        phase: plan.phase,
        polyline: result!.polyline,
        distanceMeters: result!.distanceMeters,
        durationSeconds: result!.durationSeconds,
        computedAt,
        count: plan.count,
      },
    });
    // Journal d'audit : sans coordonnées ni adresse.
    tx.set(db.collection("auditLogs").doc(), {
      actorUid: callerUid,
      actorRole,
      action: "ride.tracking_route",
      bookingId: id,
      details: { phase: plan.phase, count: plan.count, reroute, travelMode },
      at: computedAt,
    });
    return toPublic({ phase: plan.phase, ...result!, computedAt, count: plan.count });
  });
  return { route: stored, cached: false };
}
