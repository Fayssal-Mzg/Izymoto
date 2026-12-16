// Types et lecteurs de réponses de l'API Client v1. Les lecteurs vérifient la forme (le serveur reste la source
// de vérité mais une réponse inattendue ne doit jamais faire planter l'écran). Les montants sont des centimes entiers.

import { ClientApiError } from "./errors";

export interface TripPoint {
  /** Adresse normalisée (un code postal à 5 chiffres), envoyée telle quelle au devis. */
  address: string;
  lat: number;
  lng: number;
  /** Libellé court d'affichage (nom du lieu), facultatif. */
  name?: string;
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
  deferredHold: boolean;
}

/**
 * Commande créée (étape avant paiement). Les secrets de paiement (clientSecret, clé éphémère) sont volontairement
 * NON conservés ici : le lot M4d (PaymentSheet) les lira lui-même.
 */
export interface OrderStarted {
  orderId: string;
  intentType: "payment" | "setup";
  totalCents: number;
  holdScheduledFor: string | null;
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
  return { address: address(p.address), lat: lat(p.lat), lng: lng(p.lng), name: typeof p.name === "string" ? p.name : undefined };
}

/** Réponse de `GET /api/client/places/reverse` : même forme que les détails de lieu (nom fixé par l'appli). */
export function parseReversePlace(raw: unknown): TripPoint {
  const p = parsePlaceDetails(raw);
  return { address: p.address, lat: p.lat, lng: p.lng };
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
    deferredHold: q.deferredHold === true,
  };
}

export function parseOrderStarted(raw: unknown): OrderStarted {
  const o = rec(raw);
  return {
    orderId: str(o.orderId),
    intentType: o.intentType === "setup" ? "setup" : "payment",
    totalCents: cents(o.totalCents),
    holdScheduledFor: typeof o.holdScheduledFor === "string" ? o.holdScheduledFor : null,
  };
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
