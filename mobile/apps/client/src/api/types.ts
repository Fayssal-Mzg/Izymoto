// Types et lecteurs de réponses de l'API Client v1. Les lecteurs vérifient la forme (le serveur reste la source
// de vérité mais une réponse inattendue ne doit jamais faire planter l'écran). Les montants sont des centimes entiers.

import { ClientApiError } from "./errors";

/** Référence d'un point envoyée au devis (D-034) : jamais d'adresse ni de coordonnées libres. */
export type PlaceRef = { placeId: string } | { reverseId: string } | { shortcutId: string } | { rideId: string; point: "depart" | "arrivee" };

const PLACE_ID_RE = /^[A-Za-z0-9_-]{1,300}$/;
const REVERSE_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const SHORTCUT_ID_RE = /^[a-z0-9-]{1,40}$/;
const RIDE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;

/** Lit une référence d'un stockage ou d'une réponse ; toute forme inattendue donne `undefined`. */
export function readPlaceRef(v: unknown): PlaceRef | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.placeId === "string" && PLACE_ID_RE.test(o.placeId)) return { placeId: o.placeId };
  if (typeof o.reverseId === "string" && REVERSE_ID_RE.test(o.reverseId)) return { reverseId: o.reverseId };
  if (typeof o.shortcutId === "string" && SHORTCUT_ID_RE.test(o.shortcutId)) return { shortcutId: o.shortcutId };
  if (typeof o.rideId === "string" && RIDE_ID_RE.test(o.rideId) && (o.point === "depart" || o.point === "arrivee")) return { rideId: o.rideId, point: o.point };
  return undefined;
}

export interface TripPoint {
  /** Adresse d'affichage (celle du serveur). Le devis n'en reçoit jamais : il reçoit `ref`. */
  address: string;
  lat: number;
  lng: number;
  /** Libellé court d'affichage (nom du lieu), facultatif. */
  name?: string;
  /** Référence acceptée par le devis ; absente pour un ancien enregistrement (à rejouer par la recherche). */
  ref?: PlaceRef;
}

export interface Suggestion {
  placeId: string;
  primaryText: string;
  secondaryText: string;
  description: string;
}

export interface BreakdownLine {
  code: string;
  label: string;
  amountCents: number;
}

export interface Quote {
  quoteId: string | null;
  expiresAt: string | null;
  requiresDevis: boolean;
  reason: string | null;
  price: { totalCents: number; currency: string; horsForfait: boolean; breakdown: BreakdownLine[] } | null;
  route: { distanceMeters: number; durationSeconds: number; polyline: string } | null;
  when: { mode: "now" | "later"; departureAt: string; immediate: boolean };
  /** Adresses et coordonnées retenues par le serveur (affichage). */
  depart: { address: string; lat: number; lng: number } | null;
  arrivee: { address: string; lat: number; lng: number } | null;
  deferredHold: boolean;
}

/**
 * Paramètres de la PaymentSheet (M4d). Secrets de courte durée : gardés en mémoire le temps de l'ouverture de la
 * feuille, jamais stockés, jamais journalisés, jamais copiés dans une erreur ou un message.
 */
export interface PaymentParams {
  clientSecret: string;
  customerId: string;
  ephemeralKeySecret: string;
}

/** Commande créée (étape avant paiement). `payment` est null si le serveur n'a pas fourni les paramètres de paiement. */
export interface OrderStarted {
  orderId: string;
  intentType: "payment" | "setup";
  totalCents: number;
  holdScheduledFor: string | null;
  payment: PaymentParams | null;
}

/** Réponse de `POST /api/client/orders/{id}/finalize`. */
export interface OrderFinalized {
  bookingId: string;
  reservationId: string;
  status: string;
  paymentStatus: string;
}

export type SavedPlaceKind = "home" | "work" | "other";

export interface SavedPlace {
  id: string;
  kind: SavedPlaceKind;
  label: string;
  address: string;
  lat: number;
  lng: number;
}

export type QuoteWhen = { mode: "now" } | { mode: "later"; at: string };

const bad = (): never => {
  throw new ClientApiError(0, "invalid_response", "Réponse inattendue.");
};
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : bad());
const str = (v: unknown): string => (typeof v === "string" ? v : bad());
// Montants : entiers de centimes, plafonnés (10 000 €) ; durées et distances : nombres finis positifs bornés.
export const MAX_CENTS = 1_000_000;
const cents = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_CENTS ? v : bad());
const bounded = (v: unknown, max: number): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : bad());
const lat = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 90 ? v : bad());
const lng = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 180 ? v : bad());
const address = (v: unknown): string => (typeof v === "string" && v.trim().length > 0 && v.length <= 300 ? v : bad());
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : bad());

export function parseSuggestions(raw: unknown): Suggestion[] {
  return arr(rec(raw).suggestions).map((item) => {
    const s = rec(item);
    return { placeId: str(s.placeId), primaryText: str(s.primaryText), secondaryText: typeof s.secondaryText === "string" ? s.secondaryText : "", description: str(s.description) };
  });
}

export function parsePlaceDetails(raw: unknown): TripPoint {
  const p = rec(rec(raw).place);
  const ref = readPlaceRef({ placeId: p.placeId });
  return { address: address(p.address), lat: lat(p.lat), lng: lng(p.lng), name: typeof p.name === "string" ? p.name : undefined, ...(ref ? { ref } : {}) };
}

/** Réponse de `GET /api/client/places/reverse` : même forme que les détails de lieu (nom fixé par l'appli). */
export function parseReversePlace(raw: unknown): TripPoint {
  const p = parsePlaceDetails(raw);
  const ref = readPlaceRef({ reverseId: rec(rec(raw).place).reverseId });
  if (!ref) bad();
  return { address: p.address, lat: p.lat, lng: p.lng, ref };
}

function parseServerPoint(v: unknown): { address: string; lat: number; lng: number } | null {
  if (v === null || v === undefined) return null;
  const p = rec(v);
  return { address: address(p.address), lat: lat(p.lat), lng: lng(p.lng) };
}

export function parseQuote(raw: unknown): Quote {
  const q = rec(raw);
  const when = rec(q.when);
  const requiresDevis = q.requiresDevis === true;
  const priceRaw = q.price === null || q.price === undefined ? null : rec(q.price);
  const price = priceRaw
    ? {
        totalCents: cents(priceRaw.totalCents),
        currency: typeof priceRaw.currency === "string" ? priceRaw.currency : "EUR",
        horsForfait: priceRaw.horsForfait === true,
        breakdown: arr(priceRaw.breakdown).map((line) => {
          const l = rec(line);
          return { code: str(l.code), label: str(l.label), amountCents: cents(l.amountCents) };
        }),
      }
    : null;
  // Le détail doit sommer au total (contrat §4) ; sinon il n'est pas affiché (le total du serveur reste le prix).
  if (price && price.breakdown.reduce((sum, l) => sum + l.amountCents, 0) !== price.totalCents) price.breakdown = [];
  const routeRaw = q.route === null || q.route === undefined ? null : rec(q.route);
  const route = routeRaw ? { distanceMeters: bounded(routeRaw.distanceMeters, 1e7), durationSeconds: bounded(routeRaw.durationSeconds, 1e6), polyline: str(routeRaw.polyline) } : null;
  const quoteId = typeof q.quoteId === "string" && q.quoteId ? q.quoteId : null;
  // Un prix ferme exige un identifiant de devis et un prix ; sinon la réponse est inexploitable.
  if (!requiresDevis && (!price || !quoteId)) bad();
  return {
    quoteId,
    expiresAt: typeof q.expiresAt === "string" ? q.expiresAt : null,
    requiresDevis,
    reason: typeof q.reason === "string" ? q.reason : null,
    price,
    route,
    when: { mode: when.mode === "later" ? "later" : "now", departureAt: str(when.departureAt), immediate: when.immediate === true },
    depart: parseServerPoint(q.depart),
    arrivee: parseServerPoint(q.arrivee),
    deferredHold: q.deferredHold === true,
  };
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 500;

export function parseOrderStarted(raw: unknown): OrderStarted {
  const o = rec(raw);
  const payment =
    nonEmpty(o.clientSecret) && nonEmpty(o.customerId) && nonEmpty(o.ephemeralKeySecret)
      ? { clientSecret: o.clientSecret, customerId: o.customerId, ephemeralKeySecret: o.ephemeralKeySecret }
      : null;
  return {
    orderId: str(o.orderId),
    intentType: o.intentType === "setup" ? "setup" : "payment",
    totalCents: cents(o.totalCents),
    holdScheduledFor: typeof o.holdScheduledFor === "string" ? o.holdScheduledFor : null,
    payment,
  };
}

export function parseOrderFinalized(raw: unknown): OrderFinalized {
  const o = rec(raw);
  // Identifiants vides refusés : « confirmé » sans réservation ferait perdre l'identifiant de commande en attente.
  const id = (v: unknown): string => (typeof v === "string" && v.length > 0 && v.length <= 200 ? v : bad());
  return { bookingId: id(o.bookingId), reservationId: id(o.reservationId), status: str(o.status), paymentStatus: str(o.paymentStatus) };
}

const KINDS: SavedPlaceKind[] = ["home", "work", "other"];

export function parseSavedPlace(raw: unknown): SavedPlace {
  const p = rec(raw);
  const kind = KINDS.find((k) => k === p.kind);
  return { id: str(p.id), kind: kind ?? "other", label: str(p.label), address: address(p.address), lat: lat(p.lat), lng: lng(p.lng) };
}

export function parseSavedPlaces(raw: unknown): SavedPlace[] {
  return arr(rec(raw).places).map(parseSavedPlace);
}

export function parseConfigSavedMax(raw: unknown): number {
  const v = rec(raw).savedPlacesMax;
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 20;
}
