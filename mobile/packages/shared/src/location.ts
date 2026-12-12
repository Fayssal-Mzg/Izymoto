import { toDate } from "./rides";

// Position du chauffeur pendant la course (lot M3b, D-023). Fonctions pures, sans accès natif ni réseau.
// Le serveur et les règles Firestore décident de tout : ici on prépare seulement le document
// `rideLocations/{bookingId}` (mêmes bornes que les règles) et on évite d'envoyer inutilement.

// --- Constantes (miroir des règles `rideLocations` et de lib/rides/location.ts) -----------------

export const TRACKING_LEAD_MINUTES = 60;
export const TRACKED_STATUSES = ["assigned", "in_progress"] as const;
// Au moins 4 s entre deux écritures (les règles imposent 2 s).
export const MIN_SEND_INTERVAL_MS = 4_000;
export const MIN_SEND_DISTANCE_M = 10;
export const MIN_SEND_HEADING_DELTA_DEG = 20;
// Signe de vie à l'arrêt.
export const HEARTBEAT_INTERVAL_MS = 30_000;
// Relevé trop vieux ou trop imprécis : jamais envoyé.
export const MAX_FIX_AGE_MS = 10_000;
export const MAX_FIX_ACCURACY_M = 200;
const MAX_SPEED_MPS = 70;
const MAX_REPORTED_ACCURACY_M = 5000;

// --- Document de position ----------------------------------------------------------------------

// Relevé brut (forme d'`expo-location`, `timestamp` en millisecondes).
export interface RawFix {
  latitude: number;
  longitude: number;
  heading?: number | null;
  speed?: number | null;
  accuracy?: number | null;
  timestamp: number;
}

// Document écrit (sans `ts`, ajouté par `serverTimestamp()` au moment de l'écriture).
export interface LocationDoc {
  driverId: string;
  lat: number;
  lng: number;
  heading: number | null;
  speed: number | null;
  accuracy: number | null;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const round = (v: number, decimals: number): number => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};

// Relevé -> document, ou `null` si le relevé ne doit pas être envoyé : coordonnées invalides,
// relevé de plus de 10 s (ou daté du futur), précision inconnue négative (iOS) ou supérieure à 200 m.
// Cap et vitesse invalides (iOS : -1) deviennent `null` ; coordonnées arrondies à 5 décimales (~1 m).
export function toLocationDoc(fix: RawFix, uid: string, nowMs: number): LocationDoc | null {
  if (typeof uid !== "string" || uid === "") return null;
  if (!fix || !finite(fix.latitude) || !finite(fix.longitude) || !finite(fix.timestamp)) return null;
  if (fix.latitude < -90 || fix.latitude > 90 || fix.longitude < -180 || fix.longitude > 180) return null;
  if (Math.abs(nowMs - fix.timestamp) > MAX_FIX_AGE_MS) return null;

  let accuracy: number | null = null;
  if (fix.accuracy !== null && fix.accuracy !== undefined) {
    if (!finite(fix.accuracy) || fix.accuracy < 0 || fix.accuracy > MAX_FIX_ACCURACY_M) return null;
    accuracy = Math.min(round(fix.accuracy, 1), MAX_REPORTED_ACCURACY_M);
  }

  let heading: number | null = null;
  if (finite(fix.heading) && fix.heading >= 0 && fix.heading < 360) {
    const h = round(fix.heading, 1);
    heading = h >= 360 ? 0 : h;
  }

  let speed: number | null = null;
  if (finite(fix.speed) && fix.speed >= 0 && fix.speed <= MAX_SPEED_MPS) speed = round(fix.speed, 2);

  return { driverId: uid, lat: round(fix.latitude, 5), lng: round(fix.longitude, 5), heading, speed, accuracy };
}

// Relevé récent mais trop imprécis (> 200 m) : position approximative (Android « approximative », iOS sans
// position exacte) ou signal faible. Sert à prévenir le chauffeur ; un tel relevé n'est jamais envoyé.
export function isImpreciseFix(fix: RawFix, nowMs: number): boolean {
  return !!fix && finite(fix.accuracy) && fix.accuracy > MAX_FIX_ACCURACY_M && finite(fix.timestamp) && Math.abs(nowMs - fix.timestamp) <= MAX_FIX_AGE_MS;
}

// --- Cadence d'envoi ---------------------------------------------------------------------------

export interface SentState {
  lat: number;
  lng: number;
  heading: number | null;
  // Heure locale (ms) de la dernière écriture lancée.
  at: number;
}

// Distance à vol d'oiseau en mètres (formule de haversine).
export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function headingDelta(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// Envoyer ce relevé ? Premier envoi : oui. Jamais avant 4 s. Ensuite : déplacement d'au moins 10 m ou cap
// changé de plus de 20°, ou signe de vie après 30 s sans écriture (à l'arrêt).
export function shouldSend(last: SentState | null, doc: LocationDoc, nowMs: number): boolean {
  if (!last) return true;
  const elapsed = nowMs - last.at;
  if (elapsed < 0) return true; // horloge reculée : on ne bloque jamais le partage
  if (elapsed < MIN_SEND_INTERVAL_MS) return false;
  if (elapsed >= HEARTBEAT_INTERVAL_MS) return true;
  if (distanceMeters(last, doc) >= MIN_SEND_DISTANCE_M) return true;
  if (last.heading !== null && doc.heading !== null && headingDelta(last.heading, doc.heading) > MIN_SEND_HEADING_DELTA_DEG) return true;
  return false;
}

// --- Fenêtre de partage ------------------------------------------------------------------------

// Champs de `bookings/{id}` utiles au suivi, laissés bruts (Timestamp, Date, chaîne ISO…).
export interface TrackedBooking {
  id: string;
  status: string;
  driverId: string;
  trackingOpensAt: unknown;
  reservationDate: unknown;
}

export function hydrateTrackedBooking(id: string, data: unknown): TrackedBooking {
  const d = typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
  return {
    id,
    status: typeof d.status === "string" ? d.status : "",
    driverId: typeof d.driverId === "string" ? d.driverId : "",
    trackingOpensAt: d.trackingOpensAt,
    reservationDate: d.reservationDate,
  };
}

const PARIS_FORMAT = (() => {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Paris",
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    return null;
  }
})();

function parisWallToInstant(y: number, mo: number, d: number, h: number, mi: number, s: number): number | null {
  if (!PARIS_FORMAT) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  let instant = wall;
  for (let i = 0; i < 2; i++) {
    const parts = PARIS_FORMAT.formatToParts(new Date(instant));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
    if (!Number.isFinite(asUtc)) return null;
    instant -= asUtc - wall;
  }
  return instant;
}

const WALL_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const ZONED_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:Z|[+-]\d{2}:?\d{2})$/i;

// Date de départ (ms) : Timestamp / Date, ou chaîne ISO (sans fuseau = heure murale de Paris, comme le
// serveur : lib/pricing/time.ts). `null` si illisible.
export function departureMs(value: unknown): number | null {
  if (typeof value === "string") {
    const s = value.trim();
    const wall = WALL_RE.exec(s);
    if (wall) {
      const [, y, mo, d, h, mi, sec] = wall;
      const month = Number(mo);
      const day = Number(d);
      const hour = Number(h);
      const minute = Number(mi);
      const second = sec ? Number(sec) : 0;
      if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
      if (new Date(Date.UTC(Number(y), month - 1, day)).getUTCMonth() !== month - 1) return null;
      return parisWallToInstant(Number(y), month, day, hour, minute, second);
    }
    if (ZONED_RE.test(s)) {
      const t = new Date(s).getTime();
      return Number.isNaN(t) ? null : t;
    }
    return null;
  }
  return toDate(value)?.getTime() ?? null;
}

// Instant d'ouverture du partage (ms), ou `null` si la course est déjà ouverte / illisible.
// Même ordre que les règles : `trackingOpensAt` (écrit par le serveur) si c'est une date ; sinon
// `reservationDate` − 60 min (Timestamp ou chaîne ISO) ; illisible : ouvert.
export function trackingOpensAtMs(b: Pick<TrackedBooking, "status" | "trackingOpensAt" | "reservationDate">): number | null {
  if (b.status === "in_progress") return null;
  const opens = b.trackingOpensAt;
  if (opens !== undefined && opens !== null && typeof opens !== "string") {
    const t = toDate(opens)?.getTime();
    if (t !== undefined) return t;
  }
  const departure = departureMs(b.reservationDate);
  return departure === null ? null : departure - TRACKING_LEAD_MINUTES * 60_000;
}

export function trackingWindowOpen(
  b: Pick<TrackedBooking, "status" | "trackingOpensAt" | "reservationDate">,
  now: number | Date
): boolean {
  const nowMs = typeof now === "number" ? now : now.getTime();
  const opensAt = trackingOpensAtMs(b);
  return opensAt === null || nowMs >= opensAt;
}

const isTrackedStatus = (s: string): boolean => (TRACKED_STATUSES as readonly string[]).includes(s);

// Course à suivre : parmi mes courses assignées / en cours dont la fenêtre est ouverte, celle déjà
// démarrée en premier, sinon la plus proche du départ. Une seule course est partagée à la fois.
export function pickTrackedRide(rides: TrackedBooking[], uid: string, now: number): TrackedBooking | null {
  const candidates = rides.filter((r) => r.driverId === uid && uid !== "" && isTrackedStatus(r.status) && trackingWindowOpen(r, now));
  if (candidates.length === 0) return null;
  const rank = (r: TrackedBooking) => (r.status === "in_progress" ? 0 : 1);
  const opens = (r: TrackedBooking) => trackingOpensAtMs(r) ?? Number.MIN_SAFE_INTEGER;
  return [...candidates].sort((a, b) => rank(a) - rank(b) || opens(a) - opens(b) || a.id.localeCompare(b.id))[0] ?? null;
}

// Prochaine ouverture (ms) parmi mes courses dont la fenêtre est encore fermée, pour programmer la
// re-vérification. `null` s'il n'y en a pas.
export function nextOpeningMs(rides: TrackedBooking[], uid: string, now: number): number | null {
  let next: number | null = null;
  for (const r of rides) {
    if (r.driverId !== uid || uid === "" || !isTrackedStatus(r.status)) continue;
    const opens = trackingOpensAtMs(r);
    if (opens !== null && opens > now && (next === null || opens < next)) next = opens;
  }
  return next;
}

// Erreur Firestore « refusé » : le partage s'arrête proprement (course terminée, compte suspendu…).
export function isPermissionDenied(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "permission-denied";
}
