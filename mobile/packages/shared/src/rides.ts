// Courses du chauffeur (lot M3) : lecture et présentation. Fonctions pures, sans accès au réseau.
// Le serveur reste la source de vérité : l'appli ne calcule ni prix, ni part, ni statut ; elle
// affiche ce que le serveur a écrit dans `ridePool`, `bookings` (course en cours) et `driverRides`.

export type RideSource = "pool" | "active";

export interface PoolRide {
  id: string;
  reservationId: string;
  departZone: string;
  arriveeZone: string;
  distance: number | null;
  duree: number | null;
  prix: number;
  driverShareCents: number | null;
  prioriteReservation: boolean;
  reservationDate: Date | null;
  createdAt: Date | null;
}

// Course du chauffeur en cours (réservation complète, lisible pendant la course seulement).
export interface ActiveRide {
  id: string;
  reservationId: string;
  status: string;
  driverId: string;
  depart: string;
  arrivee: string;
  name: string;
  phone: string;
  notes: string;
  distance: number | null;
  duree: number | null;
  prix: number;
  driverShareCents: number | null;
  reservationDate: Date | null;
  createdAt: Date | null;
  // Étapes écrites par le serveur (statut inchangé), null tant qu'elles n'ont pas eu lieu.
  enRouteAt: Date | null;
  arrivedAt: Date | null;
}

// Historique (`driverRides/{uid}/rides`) : zones, date, statut, part chauffeur. Aucune coordonnée.
export interface HistoryRide {
  id: string;
  reservationId: string;
  status: string;
  departZone: string;
  arriveeZone: string;
  prix: number;
  driverShareCents: number | null;
  // Statut du paiement écrit par le serveur (null si absent) ; sert au calcul des gains estimés (M3e).
  paymentStatus: string | null;
  reservationDate: Date | null;
  createdAt: Date | null;
}

export type RideLookup =
  | { kind: "active"; ride: ActiveRide }
  | { kind: "pool"; ride: PoolRide }
  | { kind: "gone" };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

// Timestamp Firestore, Date ou { seconds } -> Date (null sinon).
export function toDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (isRecord(value)) {
    const toDateFn = value.toDate;
    if (typeof toDateFn === "function") {
      const d = (toDateFn as () => unknown).call(value);
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
    }
    if (typeof value.seconds === "number" && Number.isFinite(value.seconds)) {
      const d = new Date(value.seconds * 1000);
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }
  return null;
}

export function hydratePoolRide(id: string, data: unknown): PoolRide {
  const d = isRecord(data) ? data : {};
  return {
    id,
    reservationId: str(d.reservationId, id.slice(0, 8)),
    departZone: str(d.departZone),
    arriveeZone: str(d.arriveeZone),
    distance: num(d.distance),
    duree: num(d.duree),
    prix: num(d.prix) ?? 0,
    // Valeur écrite par le serveur ; l'appli ne la recalcule jamais.
    driverShareCents: num(d.driverShareCents),
    prioriteReservation: d.prioriteReservation === true,
    reservationDate: toDate(d.reservationDate),
    createdAt: toDate(d.createdAt),
  };
}

export function hydrateActiveRide(id: string, data: unknown): ActiveRide {
  const d = isRecord(data) ? data : {};
  return {
    id,
    reservationId: str(d.reservationId, id.slice(0, 8)),
    status: str(d.status),
    driverId: str(d.driverId),
    depart: str(d.depart),
    arrivee: str(d.arrivee),
    name: str(d.name),
    phone: str(d.phone),
    notes: str(d.notes),
    distance: num(d.distance),
    duree: num(d.duree),
    prix: num(d.prix) ?? 0,
    driverShareCents: num(d.driverShareCents),
    reservationDate: toDate(d.reservationDate),
    createdAt: toDate(d.createdAt),
    enRouteAt: toDate(d.driverEnRouteAt),
    arrivedAt: toDate(d.driverArrivedAt),
  };
}

export function hydrateHistoryRide(id: string, data: unknown): HistoryRide {
  const d = isRecord(data) ? data : {};
  const prix = num(d.prix) ?? 0;
  return {
    id,
    reservationId: str(d.reservationId, id.slice(0, 8)),
    status: str(d.status),
    departZone: str(d.departZone),
    arriveeZone: str(d.arriveeZone),
    prix,
    // Part retenue seulement si c'est un nombre entier de centimes ≥ 0 : sinon illisible (null), jamais recalculée.
    driverShareCents: typeof d.driverShareCents === "number" && Number.isSafeInteger(d.driverShareCents) && d.driverShareCents >= 0 ? d.driverShareCents : null,
    paymentStatus: typeof d.paymentStatus === "string" && d.paymentStatus !== "" ? d.paymentStatus : null,
    reservationDate: toDate(d.reservationDate),
    createdAt: toDate(d.createdAt),
  };
}

// Une réservation n'est « ma course en cours » que si elle m'est attribuée et en cours : sinon elle est
// traitée comme non disponible (jamais d'actions ni d'adresse affichées pour une autre course).
export function isMyActiveRide(ride: ActiveRide | null, uid: string): ride is ActiveRide {
  return ride !== null && uid !== "" && ride.driverId === uid && (ride.status === "assigned" || ride.status === "in_progress");
}

// Même fusion que `subscribeDriverRides` du site : les courses en cours viennent de `bookings`,
// l'historique de `driverRides` sans les courses déjà en cours ; plus récentes d'abord pour
// l'historique, plus proches d'abord pour les courses à venir (en cours en tête).
export function mergeDriverRides(active: ActiveRide[], history: HistoryRide[]): { active: ActiveRide[]; history: HistoryRide[] } {
  const activeIds = new Set(active.map((r) => r.id));
  const time = (d: Date | null, fallback: number) => d?.getTime() ?? fallback;
  const sortedActive = [...active].sort((a, b) => {
    if (a.status !== b.status) return a.status === "in_progress" ? -1 : b.status === "in_progress" ? 1 : 0;
    return time(a.reservationDate, Number.MAX_SAFE_INTEGER) - time(b.reservationDate, Number.MAX_SAFE_INTEGER);
  });
  const sortedHistory = history
    .filter((r) => !activeIds.has(r.id))
    .sort((a, b) => time(b.reservationDate ?? b.createdAt, 0) - time(a.reservationDate ?? a.createdAt, 0));
  return { active: sortedActive, history: sortedHistory };
}

// --- Actions proposées -----------------------------------------------------------------------

export type RideAction = "accept" | "start" | "complete" | "release" | "en_route" | "arrived";
export type RideOption = RideAction | "navigate" | "hide";

export type RideStep = "accepted" | "en_route" | "arrived" | "in_progress";

// Même déduction que `lib/rides/steps.ts` du site : le statut reste « assigned » pendant « en route »
// et « arrivé », seules les dates écrites par le serveur changent. null : ni assignée ni en cours.
export function rideStep(ride: { status: string; enRouteAt: Date | null; arrivedAt: Date | null } | null): RideStep | null {
  if (!ride) return null;
  if (ride.status === "in_progress") return "in_progress";
  if (ride.status !== "assigned") return null;
  if (ride.arrivedAt) return "arrived";
  if (ride.enRouteAt) return "en_route";
  return "accepted";
}

const STEP_LABELS: Record<RideStep, string> = {
  accepted: "Acceptée",
  en_route: "En route",
  arrived: "Arrivé",
  in_progress: "En course",
};

export function rideStepLabel(ride: { status: string; enRouteAt: Date | null; arrivedAt: Date | null } | null): string | null {
  const step = rideStep(ride);
  return step ? STEP_LABELS[step] : null;
}

// Boutons selon la source et l'étape (mêmes règles que le web : Libérer reste possible avant « Démarrer »,
// Démarrer reste possible sans « Arrivé » côté serveur mais n'est proposé qu'une fois arrivé).
// Le serveur revérifie chaque action.
export function availableOptions(source: RideSource, status: string | null, step?: RideStep | null): RideOption[] {
  if (source === "pool") return ["accept", "hide"];
  if (status === "in_progress") return ["navigate", "complete"];
  if (status === "assigned") {
    if (step === "en_route") return ["navigate", "arrived", "release"];
    if (step === "arrived") return ["navigate", "start", "release"];
    return ["navigate", "en_route", "release"];
  }
  return [];
}

export const RIDE_ACTION_PATH: Record<RideAction, string> = {
  accept: "/api/rides/accept",
  start: "/api/rides/start",
  complete: "/api/rides/complete",
  release: "/api/rides/release",
  en_route: "/api/rides/en_route",
  arrived: "/api/rides/arrived",
};

export const RELEASE_REASON_MAX = 500;

// Motif de libération : obligatoire, 500 caractères au plus (le serveur tronque et refuse le vide).
export function validateReleaseReason(raw: string): { ok: true; reason: string } | { ok: false; message: string } {
  const reason = raw.trim();
  if (!reason) return { ok: false, message: "Indiquez le motif de la libération." };
  if (reason.length > RELEASE_REASON_MAX) {
    return { ok: false, message: `Le motif ne doit pas dépasser ${RELEASE_REASON_MAX} caractères.` };
  }
  return { ok: true, reason };
}

export const RIDE_STATUS_LABELS: Record<string, string> = {
  assigned: "À démarrer",
  in_progress: "En cours",
  completed_by_driver: "Terminée",
  completed: "Terminée",
  cancelled: "Annulée",
};

export const rideStatusLabel = (status: string): string => RIDE_STATUS_LABELS[status] ?? "Statut inconnu";

// --- Messages d'erreur -----------------------------------------------------------------------

// Messages français par code serveur ; à défaut, le message du serveur (déjà en français), puis
// un texte générique. Jamais d'erreur brute.
const CODE_MESSAGES: Record<string, string> = {
  ALREADY_TAKEN: "Cette course a déjà été acceptée.",
  DRIVER_OFFLINE: "Vous devez être en service pour accepter une course.",
  OWN_RIDE: "Vous ne pouvez pas accepter votre propre course.",
  NOT_AVAILABLE: "Cette course n'est plus disponible.",
  NOT_FOUND: "Cette course n'existe plus.",
  NOT_YOUR_RIDE: "Cette course ne vous est pas attribuée.",
  BAD_STATE: "La course n'est pas dans le bon état.",
  TOO_EARLY: "Trop tôt : la course part dans plus de 3 h.",
  REASON_REQUIRED: "Indiquez le motif de la libération.",
  DRIVER_NOT_ACTIVE: "Votre compte chauffeur n'est pas validé.",
  INVALID_BOOKING: "Course invalide.",
};

export const GENERIC_ERROR = "L'action n'a pas pu aboutir. Vérifiez votre connexion et réessayez.";

export function apiErrorMessage(error: unknown): string {
  if (isRecord(error) && typeof error.status === "number") {
    const code = typeof error.code === "string" ? error.code : undefined;
    if (code && CODE_MESSAGES[code]) return CODE_MESSAGES[code];
    if (error.status === 401) return "Votre session a expiré. Reconnectez-vous.";
    if (error.status >= 500) return "Le serveur est momentanément indisponible. Réessayez dans un instant.";
    if (error.status === 429) return "Trop de tentatives. Réessayez dans un instant.";
    if (typeof error.message === "string" && error.message) return error.message;
  }
  return GENERIC_ERROR;
}

// Erreur d'écoute Firestore -> message (jamais le texte brut du SDK).
export function listenErrorMessage(error: unknown): { kind: "denied" | "other"; message: string } {
  const code = isRecord(error) && typeof error.code === "string" ? error.code : "";
  if (code === "permission-denied") {
    return { kind: "denied", message: "Passez en service pour voir les courses." };
  }
  return { kind: "other", message: "Impossible de charger les courses pour le moment. Vérifiez votre connexion." };
}

// --- Affichage -------------------------------------------------------------------------------

export function formatEuros(value: number): string {
  return `${value.toFixed(2).replace(".", ",")} €`;
}

export function formatCents(cents: number | null): string {
  return cents === null ? "—" : formatEuros(cents / 100);
}

export function formatDistance(km: number | null): string {
  return km === null ? "" : `${Math.round(km)} km`;
}

export function formatDuration(minutes: number | null): string {
  return minutes === null ? "" : `${Math.round(minutes)} min`;
}

// « 14 déc. 2026 · 09:30 », heure de Paris.
export function formatRideDate(date: Date | null): string {
  if (!date || Number.isNaN(date.getTime())) return "Date à confirmer";
  try {
    const day = date.toLocaleDateString("fr-FR", { day: "2-digit", month: "short", year: "numeric", timeZone: "Europe/Paris" });
    const time = date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
    return `${day} · ${time}`;
  } catch {
    return date.toISOString();
  }
}

// Lien d'appel : chiffres et « + » seulement (le numéro vient de la réservation du passager).
export function telUrl(phone: string): string | null {
  const cleaned = phone.replace(/[^\d+]/g, "");
  return /^\+?\d{6,15}$/.test(cleaned) ? `tel:${cleaned}` : null;
}
