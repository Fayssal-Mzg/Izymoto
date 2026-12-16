import { decodePolyline } from "@/lib/rides/tracking";
import type { LatLng } from "@/lib/pricing";
import { routeCache, snap } from "@/lib/client/mapsCache";
import { consumeMapsBudget } from "@/lib/client/mapsBudget";

// Itinéraire du devis (Google Routes, clé GOOGLE_ROUTES_API_KEY côté serveur seulement).
// Mode DRIVE : la distance qui entre dans le prix hors forfait est celle de la route
// carrossable (déterministe, comme l'écran du site), jamais une valeur de l'appli.

const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const TIMEOUT_MS = 8000;
const MAX_POLYLINE_CHARS = 100_000;

export interface QuoteRoute {
  distanceMeters: number;
  durationSeconds: number;
  polyline: string;
}

export function routesKey(): string | null {
  return process.env.GOOGLE_ROUTES_API_KEY || process.env.GOOGLE_MAPS_SERVER_API_KEY || null;
}

// null : clé absente ou réponse inutilisable (l'appelant décide : forfait sans itinéraire, ou 503/502).
export async function computeQuoteRoute(uid: string, origin: LatLng, destination: LatLng): Promise<{ route: QuoteRoute | null; reason: "no_key" | "failed" | null }> {
  const key = routesKey();
  if (!key) return { route: null, reason: "no_key" };
  const cacheKey = [origin.lat, origin.lng, destination.lat, destination.lng].map((v) => snap(v, 0.001).toFixed(3)).join(",");
  const hit = routeCache.get(cacheKey);
  if (hit) return { route: hit as QuoteRoute, reason: null };
  await consumeMapsBudget("routes", uid);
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
        destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
        travelMode: "DRIVE",
        routingPreference: "TRAFFIC_AWARE",
        languageCode: "fr-FR",
        regionCode: "FR",
        units: "METRIC",
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { route: null, reason: "failed" };
  }
  if (!res.ok) return { route: null, reason: "failed" };
  const json = (await res.json().catch(() => null)) as {
    routes?: Array<{ polyline?: { encodedPolyline?: unknown }; distanceMeters?: unknown; duration?: unknown }>;
  } | null;
  const r = json?.routes?.[0];
  const polyline = r?.polyline?.encodedPolyline;
  const distanceMeters = r?.distanceMeters;
  const duration = typeof r?.duration === "string" ? /^(\d+(?:\.\d+)?)s$/.exec(r.duration) : null;
  if (
    typeof polyline !== "string" || polyline.length === 0 || polyline.length > MAX_POLYLINE_CHARS ||
    typeof distanceMeters !== "number" || !Number.isFinite(distanceMeters) || distanceMeters <= 0 || !duration
  ) {
    return { route: null, reason: "failed" };
  }
  const durationSeconds = Math.round(Number(duration[1]));
  if (!(durationSeconds > 0) || decodePolyline(polyline).length < 2) return { route: null, reason: "failed" };
  const route = { distanceMeters: Math.round(distanceMeters), durationSeconds, polyline };
  routeCache.set(cacheKey, route);
  return { route, reason: null };
}
