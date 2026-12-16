// Course du client (M4e) : types et lecteurs STRICTS de `GET /api/client/rides/{id}` et de la liste, machine d'états
// de l'affichage et textes. Aucune logique de prix, de paiement ni de droit : le serveur décide, l'appli affiche.
// Toute réponse inattendue lève `invalid_response` (l'écran affiche une erreur, il ne plante pas).

import { ClientApiError } from "../api/errors";
import { formatCents } from "../trip/format";

export type RideStatus = "searching" | "accepted" | "driver_en_route" | "driver_arrived" | "in_progress" | "completed" | "cancelled";
const STATUSES: readonly RideStatus[] = ["searching", "accepted", "driver_en_route", "driver_arrived", "in_progress", "completed", "cancelled"];

export const RIDE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
export const isRideId = (v: unknown): v is string => typeof v === "string" && RIDE_ID_RE.test(v);

export interface Coords {
  lat: number;
  lng: number;
}

export interface RideDriver {
  firstName: string;
  photoUrl: string | null;
  moto: { brand: string; model: string; color: string; plate: string };
  /** Présent seulement si le serveur le fournit (D-036) : jamais déduit côté appli. */
  phone: string | null;
  /** Note publiée (D-036) : moyenne à 0,1 et nombre arrondi à la dizaine (10, 20…). */
  rating: { average: number; count: number } | null;
}

export interface RideTracking {
  position: { lat: number; lng: number; heading: number | null; stale: boolean } | null;
  eta: { arrivalAt: string; approximate: boolean; phase: "pickup" | "dropoff" } | null;
  polyline: string | null;
}

export interface RideCancellation {
  by: string | null;
  feeCents: number;
  paymentOutcome: string | null;
}

export type PaymentState = "authorized" | "card_saved" | "paid" | "released" | "failed" | "action_required" | "unknown";
const PAYMENT_STATES: readonly PaymentState[] = ["authorized", "card_saved", "paid", "released", "failed", "action_required", "unknown"];
/** État du paiement renvoyé par le serveur ; une valeur inconnue devient « unknown » (affichage neutre, jamais une erreur). */
export const parsePaymentState = (v: unknown): PaymentState => PAYMENT_STATES.find((s) => s === v) ?? "unknown";

export interface RideView {
  id: string;
  reservationId: string;
  status: RideStatus;
  depart: string;
  arrivee: string;
  departCoords: Coords | null;
  arriveeCoords: Coords | null;
  departureAt: string | null;
  totalCents: number | null;
  capturedCents: number | null;
  cancellation: RideCancellation | null;
  driver: RideDriver | null;
  tracking: RideTracking | null;
  shareActive: boolean;
  /** État du paiement (M4f) ; absent d'un ancien enregistrement. */
  paymentState?: PaymentState;
  /** Note déjà donnée par le client (1 à 5), sinon null (M4f). */
  rating?: number | null;
}

export interface RideSummary {
  id: string;
  status: RideStatus;
  departureAt: string | null;
}

const bad = (): never => {
  throw new ClientApiError(0, "invalid_response", "Réponse inattendue.");
};
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : bad());
const optRec = (v: unknown): Record<string, unknown> | null => (v === null || v === undefined ? null : rec(v));
const text = (v: unknown, max: number): string => (typeof v === "string" && v.length <= max ? v : bad());
const optText = (v: unknown, max: number): string => (v === undefined || v === null ? "" : text(v, max));
// Adresse d'affichage : une adresse trop longue est tronquée (jamais une course entière refusée pour cela).
const clipText = (v: unknown, max: number): string => (v === undefined || v === null ? "" : typeof v === "string" ? v.slice(0, max) : bad());
const finite = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : bad());
const isoOrNull = (v: unknown): string | null => (typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : null);
const centsOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : null);

function status(v: unknown): RideStatus {
  const found = STATUSES.find((s) => s === v);
  return found ?? bad();
}

function coords(v: unknown): Coords | null {
  const o = optRec(v);
  if (!o) return null;
  const lat = o.lat;
  const lng = o.lng;
  if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/** Numéro affichable et appelable : chiffres, « + » initial, espaces. Tout autre forme est ignorée (jamais de `tel:` douteux). */
export function safePhone(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const compact = v.replace(/[\s.-]/g, "");
  return /^\+?[0-9]{6,15}$/.test(compact) ? compact : null;
}

function parseDriver(v: unknown): RideDriver | null {
  const d = optRec(v);
  if (!d) return null;
  const moto = optRec(d.moto) ?? {};
  const photo = typeof d.photoUrl === "string" && /^https:\/\/[^\s]{1,480}$/.test(d.photoUrl) ? d.photoUrl : null;
  // Note : décorative, jamais bloquante (une forme inattendue est ignorée au lieu de faire échouer la course).
  const r = d.rating && typeof d.rating === "object" && !Array.isArray(d.rating) ? (d.rating as Record<string, unknown>) : null;
  const rating =
    r && typeof r.average === "number" && r.average >= 1 && r.average <= 5 && typeof r.count === "number" && Number.isInteger(r.count) && r.count >= 10 && r.count <= 1_000_000
      ? { average: r.average, count: r.count }
      : null;
  return {
    firstName: optText(d.firstName, 60).trim(),
    photoUrl: photo,
    moto: { brand: optText(moto.brand, 60), model: optText(moto.model, 60), color: optText(moto.color, 40), plate: optText(moto.plate, 20) },
    phone: safePhone(d.phone),
    rating,
  };
}

function parseTracking(v: unknown): RideTracking | null {
  const t = optRec(v);
  if (!t) return null;
  const p = optRec(t.position);
  const position = p
    ? (() => {
        const c = coords(p);
        return c ? { ...c, heading: typeof p.heading === "number" && Number.isFinite(p.heading) ? p.heading : null, stale: p.stale === true } : null;
      })()
    : null;
  const e = optRec(t.eta);
  const arrivalAt = e ? isoOrNull(e.arrivalAt) : null;
  const eta = e && arrivalAt ? { arrivalAt, approximate: e.approximate === true, phase: e.phase === "dropoff" ? ("dropoff" as const) : ("pickup" as const) } : null;
  const route = optRec(t.route);
  const polyline = route && typeof route.polyline === "string" && route.polyline.length > 0 && route.polyline.length <= 200_000 ? route.polyline : null;
  return { position, eta, polyline };
}

// Lecteurs partagés avec l'historique (M4f).
export { status as parseRideStatus, isoOrNull, centsOrNull, clipText, rec as recOf, bad as badResponse };

const LIVE_STATUSES: readonly RideStatus[] = ["accepted", "driver_en_route", "driver_arrived", "in_progress"];

export function parseRide(raw: unknown): RideView {
  const root = rec(raw);
  const r = rec(root.ride);
  const id = text(r.id, 200);
  if (!isRideId(id)) bad();
  const c = optRec(r.cancellation);
  const parsedStatus = status(r.status);
  // Défense en profondeur : téléphone et position du chauffeur ne sont gardés que de l'acceptation au trajet en cours.
  const live = LIVE_STATUSES.includes(parsedStatus);
  const driver = parseDriver(root.driver);
  return {
    id,
    reservationId: optText(r.reservationId, 60),
    status: parsedStatus,
    depart: clipText(r.depart, 300),
    arrivee: clipText(r.arrivee, 300),
    departCoords: coords(r.departCoords),
    arriveeCoords: coords(r.arriveeCoords),
    departureAt: isoOrNull(r.departureAt),
    totalCents: centsOrNull(r.totalCents),
    capturedCents: centsOrNull(r.capturedCents),
    cancellation: c ? { by: typeof c.by === "string" ? c.by : null, feeCents: centsOrNull(c.feeCents) ?? 0, paymentOutcome: typeof c.paymentOutcome === "string" ? c.paymentOutcome : null } : null,
    driver: driver && !live ? { ...driver, phone: null } : driver,
    tracking: live ? parseTracking(root.tracking) : null,
    shareActive: root.shareActive === true,
    paymentState: parsePaymentState(r.paymentState),
    rating: (() => {
      const given = optRec(r.rating)?.stars;
      return typeof given === "number" && Number.isInteger(given) && given >= 1 && given <= 5 ? given : null;
    })(),
  };
}

export function parseRideList(raw: unknown): RideSummary[] {
  const list = rec(raw).rides;
  if (!Array.isArray(list)) return bad();
  const out: RideSummary[] = [];
  for (const item of list) {
    const r = rec(item);
    const id = text(r.id, 200);
    if (!isRideId(id)) continue;
    out.push({ id, status: status(r.status), departureAt: isoOrNull(r.departureAt) });
  }
  return out;
}

// ---------------------------------------------------------------- Machine d'états de l'affichage

export type RidePhase = "searching" | "assigned" | "enRoute" | "arrived" | "inProgress" | "completed" | "cancelled";

const PHASES: Record<RideStatus, RidePhase> = {
  searching: "searching",
  accepted: "assigned",
  driver_en_route: "enRoute",
  driver_arrived: "arrived",
  in_progress: "inProgress",
  completed: "completed",
  cancelled: "cancelled",
};

export const phaseOf = (s: RideStatus): RidePhase => PHASES[s];
export const isTerminal = (s: RideStatus): boolean => s === "completed" || s === "cancelled";
/** Le partage de trajet n'a de sens que tant que la course n'est ni terminée ni annulée (le serveur tranche : 409 `not_shareable`). */
export const isShareable = (s: RideStatus): boolean => !isTerminal(s);
/** Indice d'affichage seulement : le serveur reste juge (`not_cancellable`). Course démarrée : pas de bouton. */
export const showsCancel = (s: RideStatus): boolean => !isTerminal(s) && s !== "in_progress";
/** Carte du chauffeur : à partir de l'acceptation (le serveur ne l'envoie pas avant). */
export const showsDriver = (view: RideView): boolean => view.driver !== null && view.status !== "searching" && view.status !== "cancelled";

/**
 * Passage d'un état à un autre : un état terminal ne revient jamais en arrière (une lecture tardive d'avant l'annulation
 * ne doit pas ressusciter la course) ; sinon la dernière lecture du serveur fait foi.
 */
export function mergeRide(previous: RideView | null, next: RideView): RideView {
  // Un état terminal est gelé : ni retour en arrière, ni passage d'un état terminal à l'autre (annulée <-> terminée).
  if (previous && isTerminal(previous.status) && previous.id === next.id && previous.status !== next.status) return previous;
  return next;
}

export function phaseTitle(view: RideView): string {
  switch (phaseOf(view.status)) {
    case "searching":
      return "Recherche d'un chauffeur";
    case "assigned":
      return view.driver?.firstName ? `${view.driver.firstName} a accepté votre course` : "Chauffeur trouvé";
    case "enRoute":
      return "Votre chauffeur est en route";
    case "arrived":
      return "Votre chauffeur est arrivé";
    case "inProgress":
      return "Course en cours";
    case "completed":
      return "Course terminée";
    case "cancelled":
      return "Course annulée";
  }
}

export function phaseSubtitle(view: RideView): string | null {
  switch (phaseOf(view.status)) {
    case "searching":
      return "Nous vous prévenons dès qu'un chauffeur accepte.";
    case "assigned":
      return "Il se prépare à venir vous chercher.";
    case "enRoute":
      return null;
    case "arrived":
      return "Il vous attend au point de départ.";
    case "inProgress":
      return null;
    case "completed":
      return "Merci d'avoir choisi Izymoto.";
    case "cancelled":
      return cancelledMessage(view);
  }
}

/** Message court d'une course annulée (par le client, l'admin, le chauffeur après attente, ou faute de chauffeur). */
export function cancelledMessage(view: Pick<RideView, "cancellation">): string {
  const c = view.cancellation;
  const fee = c && c.feeCents > 0 ? ` Frais d'annulation : ${formatCents(c.feeCents)}.` : "";
  if (!c) return "Votre course n'a pas pu avoir lieu. Aucune somme n'est débitée.";
  switch (c.by) {
    case "client":
      return `Vous avez annulé la course.${fee || " Aucun frais."}`;
    case "driver_no_show":
      return `Votre chauffeur vous a attendu sur place : la course est annulée.${fee}`;
    case "no_driver":
      return "Aucun chauffeur disponible. Aucune somme n'est débitée.";
    case "admin":
      return `Votre course a été annulée par Izymoto.${fee || " Aucune somme n'est débitée."}`;
    default:
      return `Votre course a été annulée.${fee}`;
  }
}

/** « Arrivée dans 4 min » / « Arrivée vers 14 h 32 » ; null sans estimation du serveur. */
export function etaText(eta: { arrivalAt: string; approximate: boolean; phase: "pickup" | "dropoff" | "generic" } | null, nowMs: number, timeZone = "Europe/Paris"): string | null {
  if (!eta) return null;
  const at = Date.parse(eta.arrivalAt);
  if (!Number.isFinite(at)) return null;
  const about = eta.approximate ? "environ " : "";
  const target = eta.phase === "dropoff" ? "Arrivée à destination" : eta.phase === "generic" ? "Arrivée estimée" : "Arrivée du chauffeur";
  const minutes = Math.round((at - nowMs) / 60_000);
  if (minutes <= 0) return `${target} imminente`;
  if (minutes < 60) return `${target} dans ${about}${minutes} min`;
  const hhmm = new Intl.DateTimeFormat("fr-FR", { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(at)).replace(":", " h ");
  return `${target} vers ${hhmm}`;
}

export function formatRating(rating: RideDriver["rating"]): string | null {
  if (!rating || rating.count < 10) return null;
  return `${rating.average.toFixed(1).replace(".", ",")} · ${Math.floor(rating.count / 10) * 10}+`;
}

export function initialsOf(firstName: string): string {
  const first = firstName.trim().charAt(0);
  return first ? first.toLocaleUpperCase("fr-FR") : "?";
}

export function motoLabel(moto: RideDriver["moto"]): string {
  const name = [moto.brand, moto.model].filter(Boolean).join(" ");
  return [name, moto.color].filter(Boolean).join(" · ");
}

/** Montant final à afficher : celui encaissé, sinon le prix annoncé par le serveur. */
export function finalAmountLabel(view: Pick<RideView, "capturedCents" | "totalCents">): string | null {
  const cents = view.capturedCents ?? view.totalCents;
  return cents === null ? null : formatCents(cents);
}

/** Points à cadrer sur la carte selon l'état (départ, arrivée, moto du chauffeur). */
export function fitPoints(view: RideView): Coords[] {
  const pos = view.tracking?.position ?? null;
  const driver: Coords | null = pos ? { lat: pos.lat, lng: pos.lng } : null;
  const d = view.departCoords;
  const a = view.arriveeCoords;
  const phase = phaseOf(view.status);
  const pts: Array<Coords | null> =
    phase === "assigned" || phase === "enRoute" || phase === "arrived" ? [driver, d] : phase === "inProgress" ? [driver, a] : [d, a];
  const list = pts.filter((p): p is Coords => p !== null);
  return list.length > 0 ? list : [d, a].filter((p): p is Coords => p !== null);
}

// ---------------------------------------------------------------- Reprise au lancement

const WINDOW_MS = 60 * 60_000;
const RANK: Record<RideStatus, number> = { in_progress: 4, driver_arrived: 3, driver_en_route: 2, accepted: 1, searching: 0, completed: -1, cancelled: -1 };

/**
 * Course à rouvrir au lancement : en cours / arrivée / en route, ou acceptée / en recherche dont le départ est dans
 * l'heure (ou sans date). Une course programmée plus tard ne détourne pas l'accueil.
 */
export function pickActiveRide(rides: readonly RideSummary[], nowMs: number): RideSummary | null {
  const live = rides.filter((r) => {
    if (isTerminal(r.status)) return false;
    if (RANK[r.status] >= 2) return true;
    const at = r.departureAt ? Date.parse(r.departureAt) : NaN;
    return !Number.isFinite(at) || at - nowMs <= WINDOW_MS;
  });
  live.sort((a, b) => RANK[b.status] - RANK[a.status] || (Date.parse(a.departureAt ?? "") || 0) - (Date.parse(b.departureAt ?? "") || 0));
  return live[0] ?? null;
}
