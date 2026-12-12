// Fonctions PURES du suivi de course (lot M3b) : géométrie, interpolation, heure d'arrivée.
// Utilisées par la page client (app/profil/courses/[id]) et par la route d'itinéraire
// (contrôle de déviation côté serveur). Aucune dépendance, aucune entrée/sortie.

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_M = 6371008.8;
const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

// Décode une polyligne encodée Google (précision 1e-5). Chaîne invalide -> tableau vide.
export function decodePolyline(encoded: string): LatLng[] {
  const points: LatLng[] = [];
  if (typeof encoded !== "string" || encoded.length === 0 || encoded.length > 200_000) return points;
  let index = 0;
  let lat = 0;
  let lng = 0;
  const readValue = (): number | null => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (index >= encoded.length) return null;
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) return null;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    const dLat = readValue();
    const dLng = dLat === null ? null : readValue();
    if (dLat === null || dLng === null) return [];
    lat += dLat;
    lng += dLng;
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

// Distance entre deux points, en mètres (grand cercle).
export function haversine(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Azimut de a vers b, en degrés [0, 360).
export function bearing(a: LatLng, b: LatLng): number {
  const dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

// Interpolation d'angle par le plus court chemin (degrés, résultat dans [0, 360)).
export function lerpAngle(from: number, to: number, t: number): number {
  const delta = ((((to - from) % 360) + 540) % 360) - 180;
  return (((from + delta * t) % 360) + 360) % 360;
}

export interface PolylineProjection {
  // Distance du point à la polyligne (m).
  distance: number;
  // Distance restante le long de la polyligne, du point projeté à l'arrivée (m).
  remaining: number;
}

// Projection d'un point sur une polyligne (plan local équirectangulaire : exact à
// l'échelle d'une ville). Polyligne vide -> null.
export function projectOnPolyline(p: LatLng, pts: LatLng[]): PolylineProjection | null {
  if (pts.length === 0) return null;
  if (pts.length === 1) {
    const d = haversine(p, pts[0]);
    return { distance: d, remaining: 0 };
  }
  const cos = Math.cos(toRad(p.lat));
  const toXY = (q: LatLng) => ({
    x: toRad(q.lng - p.lng) * cos * EARTH_RADIUS_M,
    y: toRad(q.lat - p.lat) * EARTH_RADIUS_M,
  });
  let best = Infinity;
  let bestIndex = 0;
  let bestT = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = toXY(pts[i]);
    const b = toXY(pts[i + 1]);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    // Le point est l'origine du repère : t = projection de (0,0) - a sur ab.
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (-a.x * dx - a.y * dy) / len2));
    const d = Math.hypot(a.x + t * dx, a.y + t * dy);
    if (d < best) {
      best = d;
      bestIndex = i;
      bestT = t;
    }
  }
  const a = pts[bestIndex];
  const b = pts[bestIndex + 1];
  const foot: LatLng = { lat: a.lat + (b.lat - a.lat) * bestT, lng: a.lng + (b.lng - a.lng) * bestT };
  let remaining = haversine(foot, b);
  for (let i = bestIndex + 1; i < pts.length - 1; i++) remaining += haversine(pts[i], pts[i + 1]);
  return { distance: best, remaining };
}

export function distanceToPolyline(p: LatLng, pts: LatLng[]): number {
  return projectOnPolyline(p, pts)?.distance ?? Infinity;
}

export function remainingAlong(p: LatLng, pts: LatLng[]): number {
  return projectOnPolyline(p, pts)?.remaining ?? 0;
}

// ---------------------------------------------------------------------------
// Constantes du suivi.
export const STALE_AFTER_MS = 30_000; // position plus ancienne : marqueur grisé
export const JUMP_AFTER_MS = 15_000; // écart de temps au-delà duquel on saute sans animer
export const JUMP_DISTANCE_M = 500; // écart de distance au-delà duquel on saute sans animer
export const OFF_ROUTE_M = 150; // déviation franche
export const OFF_ROUTE_MAX_ACCURACY_M = 50; // précision minimale pour juger une déviation
export const MIN_SPEED_FOR_HEADING = 1; // m/s : sous ce seuil le cap du GPS n'est pas fiable
export const MIN_MOVE_FOR_BEARING_M = 5;
export const SPEED_ALPHA = 0.2;
export const MIN_SPEED_SAMPLES = 5;
const DEFAULT_URBAN_SPEED = 8; // m/s (~29 km/h)
const MIN_ETA_SPEED = 1.5;
const MAX_ETA_SPEED = 30;
const CIRCUITY = 1.3; // rapport trajet routier / vol d'oiseau, estimation sans itinéraire

export const isStale = (ageMs: number): boolean => !(ageMs <= STALE_AFTER_MS);

// Durée de l'animation d'un relevé au suivant : écart de temps entre relevés, bornée.
export const interpolationDurationMs = (previousTsMs: number, nextTsMs: number): number =>
  Math.max(1000, Math.min(6000, nextTsMs - previousTsMs));

// Saut direct (pas d'animation) si le relevé est très en retard ou très loin.
export function shouldJump(previous: LatLng, next: LatLng, previousTsMs: number, nextTsMs: number): boolean {
  return nextTsMs - previousTsMs > JUMP_AFTER_MS || haversine(previous, next) > JUMP_DISTANCE_M;
}

// Interpolation de position ; la longitude suit le plus court chemin (antiméridien).
export const lerpPoint = (a: LatLng, b: LatLng, t: number): LatLng => {
  const dLng = ((((b.lng - a.lng) % 360) + 540) % 360) - 180;
  const lng = a.lng + dLng * t;
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lng: lng > 180 ? lng - 360 : lng < -180 ? lng + 360 : lng,
  };
};

export interface Fix extends LatLng {
  heading?: number | null;
  speed?: number | null;
  accuracy?: number | null;
}

// Cap à afficher : `heading` si le chauffeur roule, sinon azimut entre deux relevés
// distants de plus de 5 m, sinon dernier cap connu.
export function displayHeading(previous: Fix | null, next: Fix, lastHeading: number | null): number | null {
  const speed = typeof next.speed === "number" ? next.speed : 0;
  if (typeof next.heading === "number" && Number.isFinite(next.heading) && speed > MIN_SPEED_FOR_HEADING) return next.heading;
  if (previous && haversine(previous, next) > MIN_MOVE_FOR_BEARING_M) return bearing(previous, next);
  return lastHeading;
}

// Moyenne exponentielle des vitesses de déplacement (> 1 m/s).
export function smoothSpeed(previous: { value: number | null; samples: number }, speed: number | null | undefined) {
  if (typeof speed !== "number" || !Number.isFinite(speed) || !(speed > MIN_SPEED_FOR_HEADING)) return previous;
  return {
    value: previous.value === null ? speed : previous.value + SPEED_ALPHA * (speed - previous.value),
    samples: previous.samples + 1,
  };
}

// Déviation : les deux derniers relevés précis sont à plus de 150 m de la polyligne.
export function isOffRoute(recent: Array<{ distance: number; accuracy: number | null | undefined }>): boolean {
  if (recent.length < 2) return false;
  return recent.slice(-2).every(
    (r) => typeof r.accuracy === "number" && r.accuracy <= OFF_ROUTE_MAX_ACCURACY_M && r.distance > OFF_ROUTE_M
  );
}

export interface EtaInput {
  position: LatLng;
  // Itinéraire en cache (polyligne décodée + totaux de l'itinéraire), s'il existe.
  route?: { points: LatLng[]; distanceMeters: number; durationSeconds: number } | null;
  // Destination (point d'arrivée de la phase) pour l'estimation à vol d'oiseau.
  destination?: LatLng | null;
  smoothedSpeed: { value: number | null; samples: number };
  nowMs: number;
}

export interface Eta {
  arrivalMs: number; // heure d'arrivée, arrondie à la minute
  remainingMeters: number;
  // true : estimation à vol d'oiseau (pas d'itinéraire) — à signaler à l'utilisateur.
  approximate: boolean;
}

const clampSpeed = (v: number) => Math.max(MIN_ETA_SPEED, Math.min(MAX_ETA_SPEED, v));
const roundToMinute = (ms: number) => Math.round(ms / 60_000) * 60_000;

export function computeEta({ position, route, destination, smoothedSpeed, nowMs }: EtaInput): Eta | null {
  if (!Number.isFinite(position.lat) || !Number.isFinite(position.lng) || !Number.isFinite(nowMs)) return null;
  const observed =
    smoothedSpeed.samples >= MIN_SPEED_SAMPLES && Number.isFinite(smoothedSpeed.value) ? smoothedSpeed.value : null;
  if (route &&
    Number.isFinite(route.distanceMeters) &&
    Number.isFinite(route.durationSeconds) && route.points.length >= 2 && route.durationSeconds > 0 && route.distanceMeters > 0) {
    const remainingMeters = remainingAlong(position, route.points);
    const routeSpeed = route.distanceMeters / route.durationSeconds;
    const speed = clampSpeed(observed !== null ? 0.5 * routeSpeed + 0.5 * observed : routeSpeed);
    return { arrivalMs: roundToMinute(nowMs + (remainingMeters / speed) * 1000), remainingMeters, approximate: false };
  }
  const target = destination ?? null;
  if (!target || !Number.isFinite(target.lat) || !Number.isFinite(target.lng)) return null;
  const remainingMeters = haversine(position, target) * CIRCUITY;
  const speed = clampSpeed(observed ?? DEFAULT_URBAN_SPEED);
  return { arrivalMs: roundToMinute(nowMs + (remainingMeters / speed) * 1000), remainingMeters, approximate: true };
}
