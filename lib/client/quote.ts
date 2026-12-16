import { randomUUID } from "node:crypto";
import { Timestamp } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import {
  calculerPrixCourse,
  DISTANCE_MAX_KM,
  haversineKm,
  identifierZone,
  isValidLatLng,
  MAJORATION_NUIT,
  MAJORATION_RESERVATION_TARDIVE,
  MAJORATION_SOIR,
  MAJORATION_WEEKEND,
  parseReservationDate,
  type LatLng,
  type ZoneKey,
} from "@/lib/pricing";
import { isDeferredHold } from "@/lib/payments/deferredHold";
import { fail } from "@/lib/client/route";
import { QUOTE_TTL_SECONDS, type PricingConfig } from "@/lib/client/pricingConfig";
import { computeQuoteRoute, type QuoteRoute } from "@/lib/client/routes";
import { coordsMatchZone } from "@/lib/client/zoneGeo";
import { PLACE_ID_RE, placeDetails } from "@/lib/client/places";
import { COLLECTION_REVERSE_REFS } from "@/lib/client/reverse";
import { SHORTCUTS } from "@/lib/client/shortcuts";
import { clientStatusOf, RESERVED_ID_RE, validBookingId } from "@/lib/client/rides";

// Devis instantané de l'appli Client (lot M4a). La formule est celle du site (`lib/pricing`) ;
// seule la configuration serveur (supplément priorité) et la distance routière (Google Routes,
// côté serveur) sont propres à l'appli. Un montant venu de l'appli n'est jamais lu.

export const COLLECTION_QUOTES = "clientQuotes";
const IMMEDIATE_LEAD_MS = 15 * 60_000; // « maintenant » : départ dans 15 min (délai minimal du site)
const MIN_LATER_LEAD_MS = 15 * 60_000;
const MAX_ADVANCE_MS = 366 * 24 * 3600_000;
// Même seuil que le site : un départ à moins de 1 h 15 impose la priorité.
export const PRIORITY_BELOW_MS = 75 * 60_000;

export interface Point {
  address: string;
  lat: number;
  lng: number;
}

export type WhenInput = { mode: "now" } | { mode: "later"; at: string };

// Un point du devis est une RÉFÉRENCE : l'adresse et les coordonnées sont relues par le serveur
// (Places, géocodage inverse mémorisé ou raccourci canonique), jamais prises dans la requête (D-034).
export type PointRef =
  | { kind: "place"; placeId: string }
  | { kind: "reverse"; reverseId: string }
  | { kind: "shortcut"; shortcutId: string }
  // « Recommander » : départ ou arrivée d'une course PASSÉE du même compte, relus par le serveur (lot M4f).
  | { kind: "ride"; rideId: string; point: "depart" | "arrivee" };

export interface QuoteRequest {
  depart: PointRef;
  arrivee: PointRef;
  when: WhenInput;
  service: "transfer" | "mise_a_disposition";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const RIDE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;

const asRef = (v: unknown, label: string): PointRef => {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const bad = () => fail(400, "invalid_address", `Adresse de ${label} invalide : sélectionnez-la dans la recherche d'adresses.`);
  if (o.rideId !== undefined) {
    const keys = Object.keys(o);
    if (keys.length !== 2 || typeof o.rideId !== "string" || (o.point !== "depart" && o.point !== "arrivee")) return bad();
    if (RESERVED_ID_RE.test(o.rideId)) return fail(404, "not_found", "Course introuvable.");
    return RIDE_ID_RE.test(o.rideId) ? { kind: "ride", rideId: o.rideId, point: o.point } : bad();
  }
  if (typeof o.placeId === "string") return PLACE_ID_RE.test(o.placeId) ? { kind: "place", placeId: o.placeId } : bad();
  if (typeof o.reverseId === "string") return UUID_RE.test(o.reverseId) ? { kind: "reverse", reverseId: o.reverseId } : bad();
  if (typeof o.shortcutId === "string") return SHORTCUTS.some((s) => s.id === o.shortcutId) ? { kind: "shortcut", shortcutId: o.shortcutId } : bad();
  return bad();
};

// Adresse et coordonnées d'une course passée (terminée ou annulée) du compte. Course inconnue, d'un autre compte, non
// passée ou sans coordonnées valides : 404 identique. Les contrôles de zone et de cohérence du devis s'appliquent ensuite.
async function pointOfPastRide(uid: string, rideIdRaw: string, which: "depart" | "arrivee"): Promise<Point> {
  const rideId = validBookingId(rideIdRaw);
  const b = (await getAdminFirestore().collection("bookings").doc(rideId).get()).data();
  const status = b ? clientStatusOf(b) : null;
  const coords = b?.[which === "depart" ? "departCoords" : "arriveeCoords"];
  const address = b?.[which];
  if (!b || b.userId !== uid || (status !== "completed" && status !== "cancelled") || typeof address !== "string" || !address.trim() || address.length > 300 || !isValidLatLng({ lat: coords?.lat, lng: coords?.lng })) {
    return fail(404, "not_found", "Course introuvable.");
  }
  return { address, lat: coords.lat, lng: coords.lng };
}

async function resolvePoint(uid: string, ref: PointRef, now: Date): Promise<Point> {
  if (ref.kind === "shortcut") {
    const s = SHORTCUTS.find((x) => x.id === ref.shortcutId)!;
    return { address: s.address, lat: s.lat, lng: s.lng };
  }
  if (ref.kind === "ride") return pointOfPastRide(uid, ref.rideId, ref.point);
  if (ref.kind === "reverse") {
    const d = (await getAdminFirestore().collection(COLLECTION_REVERSE_REFS).doc(ref.reverseId).get()).data();
    const exp = d?.expiresAt instanceof Timestamp ? d.expiresAt.toMillis() : 0;
    if (!d || d.uid !== uid || exp < now.getTime() || !isValidLatLng({ lat: d.lat, lng: d.lng })) {
      return fail(400, "invalid_address", "Adresse expirée ou inconnue : recommencez la recherche.");
    }
    return { address: String(d.address), lat: d.lat, lng: d.lng };
  }
  const p = await placeDetails(ref.placeId, null, { sessionOptional: true, uid });
  return { address: p.address, lat: p.lat, lng: p.lng };
}

export function parseQuoteRequest(body: Record<string, unknown>): QuoteRequest {
  const depart = asRef(body.depart, "départ");
  const arrivee = asRef(body.arrivee, "arrivée");
  const w = (body.when && typeof body.when === "object" ? body.when : null) as Record<string, unknown> | null;
  let when: WhenInput;
  if (w?.mode === "now") when = { mode: "now" };
  else if (w?.mode === "later" && typeof w.at === "string") when = { mode: "later", at: w.at };
  else return fail(400, "invalid_request", "Indiquez « maintenant » ou une date de départ.");
  const service = body.service === undefined ? "transfer" : body.service;
  if (service !== "transfer" && service !== "mise_a_disposition") return fail(400, "invalid_request", "Service inconnu.");
  return { depart, arrivee, when, service };
}

export interface Departure {
  at: Date;
  immediate: boolean;
}

// Résout l'instant de départ à l'instant `now` (règles de délai, 400 sinon).
export function resolveDeparture(when: WhenInput, now: Date): Departure {
  if (when.mode === "now") return { at: new Date(now.getTime() + IMMEDIATE_LEAD_MS), immediate: true };
  const d = parseReservationDate(when.at);
  if (!d) return fail(400, "invalid_date", "Date et heure de départ invalides.");
  const diff = d.getTime() - now.getTime();
  if (diff < 0) return fail(400, "date_in_past", "La date de départ est dépassée. Veuillez en choisir une autre.");
  if (diff < MIN_LATER_LEAD_MS) return fail(400, "date_too_soon", "Départ trop proche : choisissez « Maintenant » ou une heure plus tardive.");
  if (diff > MAX_ADVANCE_MS) return fail(400, "date_too_far", "La réservation ne peut pas être programmée plus d'un an à l'avance.");
  return { at: d, immediate: false };
}

export type RideKind = "immediate" | "scheduled";

// « Immédiate » : départ à moins de 1 h 15 de la commande ; sinon programmée.
export const rideKindFor = (departureMs: number, createdMs: number): RideKind =>
  departureMs - createdMs < PRIORITY_BELOW_MS ? "immediate" : "scheduled";

export interface BreakdownLine {
  code: "base" | "late" | "night" | "evening" | "weekend" | "priority";
  label: string;
  amountCents: number;
}

export interface ClientPrice {
  totalCents: number;
  horsForfait: boolean;
  departZone: ZoneKey | null;
  arriveeZone: ZoneKey | null;
  baseCents: number;
  priorityCents: number;
  breakdown: BreakdownLine[];
}

const ZONE_LABELS: Record<string, string> = {
  paris: "Paris", petite_couronne: "Petite couronne", grande_couronne: "Grande couronne", roissy: "Roissy-CDG",
  orly: "Orly", leBourget: "Le Bourget", beauvais: "Beauvais", disneyland: "Disneyland", laDefense: "La Défense",
};
const MAJORATION_CODES: Record<string, BreakdownLine["code"]> = {
  [MAJORATION_RESERVATION_TARDIVE.type]: "late",
  [MAJORATION_NUIT.type]: "night",
  [MAJORATION_SOIR.type]: "evening",
  [MAJORATION_WEEKEND.type]: "weekend",
};

// Prix d'une course : `calculerPrixCourse` du site + supplément priorité de la configuration.
// `distanceKm` : distance routière (obligatoire en pratique pour le hors forfait).
export function computeClientPrice(
  p: { depart: string; arrivee: string; distanceKm: number | null; departureAt: Date },
  config: PricingConfig,
  now: Date
): ClientPrice {
  const prix = calculerPrixCourse(
    { depart: p.depart, arrivee: p.arrivee, distanceKm: p.distanceKm, reservationDate: p.departureAt, prioriteReservation: false },
    now
  );
  const priorityApplies = config.priority.enabled && p.departureAt.getTime() - now.getTime() < PRIORITY_BELOW_MS;
  const priorityCents = priorityApplies ? config.priority.amountCents : 0;
  const baseLabel = prix.horsForfait
    ? `Trajet hors forfait (${(p.distanceKm ?? 0).toFixed(1).replace(".", ",")} km)`
    : `${ZONE_LABELS[prix.departZone ?? ""] ?? "Départ"} → ${ZONE_LABELS[prix.arriveeZone ?? ""] ?? "Arrivée"} (forfait)`;
  const breakdown: BreakdownLine[] = [{ code: "base", label: baseLabel, amountCents: Math.round(prix.prixBase * 100) }];
  for (const m of prix.majorations) {
    breakdown.push({ code: MAJORATION_CODES[m.type] ?? "late", label: m.type, amountCents: Math.round(m.montant * 100) });
  }
  if (priorityCents > 0) breakdown.push({ code: "priority", label: "Priorité", amountCents: priorityCents });
  return {
    totalCents: Math.round(prix.prix * 100) + priorityCents,
    horsForfait: prix.horsForfait,
    departZone: prix.departZone,
    arriveeZone: prix.arriveeZone,
    baseCents: Math.round(prix.prixBase * 100),
    priorityCents,
    breakdown,
  };
}

export interface QuoteResponse {
  quoteId: string | null;
  expiresAt: string | null;
  requiresDevis: boolean;
  reason: "long_distance" | "mise_a_disposition" | null;
  price: { totalCents: number; currency: "EUR"; horsForfait: boolean; breakdown: BreakdownLine[] } | null;
  route: QuoteRoute | null;
  when: { mode: "now" | "later"; departureAt: string; immediate: boolean };
  depart: Point;
  arrivee: Point;
  deferredHold: boolean;
}

export async function createQuote(uid: string, req: QuoteRequest, config: PricingConfig, now: Date = new Date()): Promise<QuoteResponse> {
  const departure = resolveDeparture(req.when, now);
  const [departPoint, arriveePoint] = [await resolvePoint(uid, req.depart, now), await resolvePoint(uid, req.arrivee, now)];
  const base = {
    when: { mode: req.when.mode, departureAt: departure.at.toISOString(), immediate: departure.immediate },
    depart: departPoint,
    arrivee: arriveePoint,
    deferredHold: isDeferredHold(departure.at.toISOString(), now),
  };
  const devis = (reason: "long_distance" | "mise_a_disposition", route: QuoteRoute | null): QuoteResponse => ({
    quoteId: null, expiresAt: null, requiresDevis: true, reason, price: null, route, ...base,
  });
  if (req.service === "mise_a_disposition") return devis("mise_a_disposition", null);

  const origin: LatLng = { lat: departPoint.lat, lng: departPoint.lng };
  const destination: LatLng = { lat: arriveePoint.lat, lng: arriveePoint.lng };
  const straightKm = haversineKm(origin, destination);
  if (straightKm > DISTANCE_MAX_KM) return fail(400, "distance_invalid", "Distance du trajet hors de la zone desservie.");
  if (straightKm < 0.1) return fail(400, "same_address", "Le départ et l'arrivée sont identiques.");

  const departZone = identifierZone(departPoint.address);
  const arriveeZone = identifierZone(arriveePoint.address);
  if (!departZone || !arriveeZone) {
    return fail(400, "address_incomplete", "Adresse incomplète : précisez la rue, le code postal et la ville.");
  }
  if (!coordsMatchZone(departZone, origin) || !coordsMatchZone(arriveeZone, destination)) {
    return fail(400, "address_mismatch", "L'adresse ne correspond pas à sa position. Veuillez la sélectionner à nouveau.");
  }

  const { route, reason } = await computeQuoteRoute(uid, origin, destination);
  const forfaitPrice = computeClientPrice({ depart: departPoint.address, arrivee: arriveePoint.address, distanceKm: null, departureAt: departure.at }, config, now);
  let distanceKm: number | null = null;
  if (forfaitPrice.horsForfait) {
    if (!route) {
      return reason === "no_key"
        ? fail(503, "routes_unavailable", "Le calcul du prix est momentanément indisponible.")
        : fail(502, "routes_failed", "Le calcul du prix est momentanément indisponible.");
    }
    distanceKm = Math.round(route.distanceMeters / 100) / 10;
    // Cohérence route / ligne droite : une distance routière absurde pour ces deux points n'entre jamais dans un prix.
    if (distanceKm <= DISTANCE_MAX_KM && (distanceKm < straightKm * 0.9 || distanceKm > straightKm * 25 + 10)) {
      return fail(502, "routes_failed", "Le calcul du prix est momentanément indisponible.");
    }
    if (distanceKm > DISTANCE_MAX_KM) return fail(400, "distance_invalid", "Distance du trajet hors de la zone desservie.");
    if (distanceKm >= config.longDistanceKm) return devis("long_distance", route);
  } else if (route) {
    distanceKm = Math.round(route.distanceMeters / 100) / 10;
  }
  const price = distanceKm !== null && forfaitPrice.horsForfait
    ? computeClientPrice({ depart: departPoint.address, arrivee: arriveePoint.address, distanceKm, departureAt: departure.at }, config, now)
    : forfaitPrice;

  const quoteId = randomUUID();
  const expiresAt = new Date(now.getTime() + QUOTE_TTL_SECONDS * 1000);
  await getAdminFirestore().collection(COLLECTION_QUOTES).doc(quoteId).set({
    uid,
    depart: departPoint,
    arrivee: arriveePoint,
    mode: req.when.mode,
    laterAt: req.when.mode === "later" ? departure.at.toISOString() : null,
    departureAt: departure.at.toISOString(),
    distanceKm,
    distanceMeters: route?.distanceMeters ?? null,
    durationSeconds: route?.durationSeconds ?? null,
    horsForfait: price.horsForfait,
    totalCents: price.totalCents,
    createdAt: Timestamp.fromDate(now),
    expiresAt: Timestamp.fromDate(expiresAt),
    order: null,
  });
  return {
    quoteId,
    expiresAt: expiresAt.toISOString(),
    requiresDevis: false,
    reason: null,
    price: { totalCents: price.totalCents, currency: "EUR", horsForfait: price.horsForfait, breakdown: price.breakdown },
    route,
    ...base,
  };
}
