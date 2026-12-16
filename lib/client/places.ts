import { fail } from "@/lib/client/route";
import { isValidLatLng } from "@/lib/pricing";
import { detailsCache } from "@/lib/client/mapsCache";
import { consumeMapsBudget } from "@/lib/client/mapsBudget";

// Recherche d'adresses par le serveur (Places API New) : la clé Google ne quitte jamais le
// serveur. Clé : GOOGLE_MAPS_SERVER_API_KEY, à défaut GOOGLE_ROUTES_API_KEY.

const AUTOCOMPLETE_URL = "https://places.googleapis.com/v1/places:autocomplete";
const DETAILS_URL = "https://places.googleapis.com/v1/places/";
const TIMEOUT_MS = 6000;
// Centre de Paris ; biais de 50 km (maximum accepté par Google), toute la France autorisée.
export const PARIS_CENTER = { lat: 48.8566, lng: 2.3522 };
const BIAS_RADIUS_M = 50_000;

export const SESSION_TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const PLACE_ID_RE = /^[A-Za-z0-9_-]{10,300}$/;

export function mapsKey(): string {
  const key = process.env.GOOGLE_MAPS_SERVER_API_KEY || process.env.GOOGLE_ROUTES_API_KEY;
  if (!key) return fail(503, "maps_unavailable", "La recherche d'adresses est momentanément indisponible.");
  return key;
}

export interface Suggestion {
  placeId: string;
  primaryText: string;
  secondaryText: string;
  description: string;
}

async function googleJson(url: string, init: RequestInit): Promise<{ ok: boolean; status: number; json: unknown }> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const json: unknown = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json };
  } catch {
    return fail(502, "maps_failed", "La recherche d'adresses est momentanément indisponible.");
  }
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

export async function autocomplete(
  uid: string,
  input: unknown,
  sessionToken: unknown,
  near: unknown
): Promise<Suggestion[]> {
  if (typeof input !== "string" || input.trim().length < 2 || input.length > 200) {
    return fail(400, "invalid_request", "Saisissez au moins 2 caractères.");
  }
  if (typeof sessionToken !== "string" || !SESSION_TOKEN_RE.test(sessionToken)) {
    return fail(400, "invalid_request", "Jeton de session invalide.");
  }
  let center = PARIS_CENTER;
  if (near !== undefined && near !== null) {
    if (!isValidLatLng(near)) return fail(400, "invalid_request", "Position invalide.");
    center = { lat: near.lat, lng: near.lng };
  }
  const key = mapsKey();
  await consumeMapsBudget("autocomplete", uid);
  const r = await googleJson(AUTOCOMPLETE_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": key,
      "x-goog-fieldmask":
        "suggestions.placePrediction.placeId,suggestions.placePrediction.text.text,suggestions.placePrediction.structuredFormat",
    },
    body: JSON.stringify({
      input: input.trim(),
      sessionToken,
      languageCode: "fr",
      regionCode: "FR",
      includedRegionCodes: ["fr"],
      locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: BIAS_RADIUS_M } },
    }),
  });
  if (!r.ok) return fail(502, "maps_failed", "La recherche d'adresses est momentanément indisponible.");
  const list = (r.json as { suggestions?: unknown } | null)?.suggestions;
  const out: Suggestion[] = [];
  if (Array.isArray(list)) {
    for (const s of list) {
      const p = (s as { placePrediction?: Record<string, unknown> })?.placePrediction;
      if (!p) continue;
      const placeId = text(p.placeId);
      if (!PLACE_ID_RE.test(placeId)) continue;
      const sf = (p.structuredFormat ?? {}) as { mainText?: { text?: unknown }; secondaryText?: { text?: unknown } };
      const description = text((p.text as { text?: unknown } | undefined)?.text);
      out.push({
        placeId,
        primaryText: text(sf.mainText?.text) || description,
        secondaryText: text(sf.secondaryText?.text),
        description,
      });
      if (out.length >= 5) break;
    }
  }
  return out;
}

export interface PlaceDetails {
  placeId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  postalCode: string | null;
}

// Adresse normalisée pour la tarification : un seul code postal à 5 chiffres (zones de
// `lib/pricing`), sans « , France ».
export function normalizeAddress(formatted: string, postalCode: string | null): string {
  let a = formatted.replace(/,?\s*France\s*$/i, "").trim();
  const cps = a.match(/\b\d{5}\b/g) ?? [];
  if (cps.length === 0 && postalCode && /^\d{5}$/.test(postalCode)) {
    // « 12 Rue X, Paris » -> « 12 Rue X, 75004 Paris » : le code postal précède la ville.
    const parts = a.split(",").map((s) => s.trim());
    if (parts.length >= 2) parts[parts.length - 1] = `${postalCode} ${parts[parts.length - 1]}`;
    else parts.push(postalCode);
    a = parts.join(", ");
  }
  return a.slice(0, 300);
}

// `sessionToken` : jeton de la saisie (route details) ; null quand le serveur relit un lieu déjà
// choisi pour un devis (en général servi par le cache, sinon appel sans session).
export async function placeDetails(placeId: unknown, sessionToken: unknown, opts: { sessionOptional?: boolean; uid: string }): Promise<PlaceDetails> {
  if (typeof placeId !== "string" || !PLACE_ID_RE.test(placeId)) return fail(400, "invalid_request", "Lieu invalide.");
  const withSession = !(opts.sessionOptional && (sessionToken === undefined || sessionToken === null));
  if (withSession && (typeof sessionToken !== "string" || !SESSION_TOKEN_RE.test(sessionToken))) {
    return fail(400, "invalid_request", "Jeton de session invalide.");
  }
  const hit = detailsCache.get(placeId);
  if (hit) return hit as PlaceDetails;
  const key = mapsKey();
  await consumeMapsBudget("details", opts.uid);
  const sessionQuery = withSession ? `&sessionToken=${encodeURIComponent(sessionToken as string)}` : "";
  const r = await googleJson(`${DETAILS_URL}${encodeURIComponent(placeId)}?languageCode=fr&regionCode=FR${sessionQuery}`, {
    method: "GET",
    headers: { "x-goog-api-key": key, "x-goog-fieldmask": "id,displayName,formattedAddress,location,addressComponents" },
  });
  if (r.status === 404 || r.status === 400) return fail(404, "place_not_found", "Adresse introuvable.");
  if (!r.ok) return fail(502, "maps_failed", "La recherche d'adresses est momentanément indisponible.");
  const j = (r.json ?? {}) as {
    id?: unknown;
    displayName?: { text?: unknown };
    formattedAddress?: unknown;
    location?: { latitude?: unknown; longitude?: unknown };
    addressComponents?: Array<{ longText?: unknown; types?: unknown }>;
  };
  const loc = { lat: j.location?.latitude, lng: j.location?.longitude };
  const formatted = text(j.formattedAddress);
  if (!isValidLatLng(loc) || !formatted) return fail(404, "place_not_found", "Adresse introuvable.");
  const pc = j.addressComponents?.find((c) => Array.isArray(c.types) && (c.types as unknown[]).includes("postal_code"));
  const postalCode = pc && /^\d{5}$/.test(text(pc.longText)) ? text(pc.longText) : null;
  const details: PlaceDetails = {
    placeId,
    name: text(j.displayName?.text) || formatted.split(",")[0],
    address: normalizeAddress(formatted, postalCode),
    lat: loc.lat,
    lng: loc.lng,
    postalCode: postalCode ?? (formatted.match(/\b\d{5}\b/)?.[0] ?? null),
  };
  detailsCache.set(placeId, details);
  return details;
}
