import { identifierZone, isValidLatLng, haversineKm } from "@/lib/pricing";
import { fail } from "@/lib/client/route";
import { mapsKey, PARIS_CENTER } from "@/lib/client/places";
import { coordsMatchZone } from "@/lib/client/zoneGeo";
import { reverseCache, snap } from "@/lib/client/mapsCache";
import { consumeMapsBudget } from "@/lib/client/mapsBudget";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { Timestamp } from "firebase-admin/firestore";
import { randomUUID } from "node:crypto";

// Géocodage inverse par le serveur (Geocoding API, même clé que la recherche d'adresses) : renvoie
// une adresse au format accepté par le devis (rue, code postal à 5 chiffres, ville) avec des
// coordonnées cohérentes avec sa zone. Île-de-France seulement.

const URL_BASE = "https://maps.googleapis.com/maps/api/geocode/json";
const IDF = ["75", "77", "78", "91", "92", "93", "94", "95"];

export interface ReversePlace { address: string; lat: number; lng: number; postalCode: string; city: string }

export const REVERSE_REF_TTL_MS = 60 * 60_000;
export const COLLECTION_REVERSE_REFS = "clientPlaces";

// Le résultat est mémorisé côté serveur sous un identifiant (`reverseId`) lié au compte : le devis
// relit l'adresse et les coordonnées ici, jamais dans le corps de la requête (D-034).
async function withReference(uid: string, place: ReversePlace, nowMs: number): Promise<ReversePlace & { reverseId: string }> {
  const reverseId = randomUUID();
  await getAdminFirestore().collection(COLLECTION_REVERSE_REFS).doc(reverseId).set({
    uid, address: place.address, lat: place.lat, lng: place.lng, createdAt: Timestamp.fromMillis(nowMs), expiresAt: Timestamp.fromMillis(nowMs + REVERSE_REF_TTL_MS),
  });
  return { ...place, reverseId };
}

type Comp = { long_name?: string; types?: string[] };
const part = (c: Comp[], t: string) => c.find((x) => x.types?.includes(t))?.long_name ?? "";

export async function reverseGeocode(uid: string, latRaw: string | null, lngRaw: string | null, nowMs: number = Date.now()): Promise<ReversePlace & { reverseId: string }> {
  return withReference(uid, await reverseLookup(uid, latRaw, lngRaw), nowMs);
}

async function reverseLookup(uid: string, latRaw: string | null, lngRaw: string | null): Promise<ReversePlace> {
  const point = { lat: Number(latRaw), lng: Number(lngRaw) };
  if (latRaw === null || lngRaw === null || latRaw === "" || lngRaw === "" || !isValidLatLng(point)) {
    return fail(400, "invalid_request", "Position invalide.");
  }
  if (haversineKm(point, PARIS_CENTER) > 120) return fail(404, "out_of_area", "Position hors Île-de-France.");
  const cacheKey = `${snap(point.lat, 0.00025).toFixed(5)},${snap(point.lng, 0.00025).toFixed(5)}`;
  const hit = reverseCache.get(cacheKey);
  if (hit) return hit as ReversePlace;
  const key = mapsKey();
  await consumeMapsBudget("reverse", uid);
  let json: { status?: string; results?: Array<{ address_components?: Comp[]; geometry?: { location?: { lat?: number; lng?: number } } }> } | null;
  try {
    const res = await fetch(`${URL_BASE}?latlng=${point.lat},${point.lng}&language=fr&region=fr&result_type=street_address|premise|route&key=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return fail(502, "maps_failed", "La recherche d'adresses est momentanément indisponible.");
    json = await res.json().catch(() => null);
  } catch {
    return fail(502, "maps_failed", "La recherche d'adresses est momentanément indisponible.");
  }
  if (json?.status && json.status !== "OK" && json.status !== "ZERO_RESULTS") {
    return fail(502, "maps_failed", "La recherche d'adresses est momentanément indisponible.");
  }
  for (const r of json?.results ?? []) {
    const c = r.address_components ?? [];
    const postalCode = part(c, "postal_code");
    const city = part(c, "locality") || part(c, "postal_town");
    const street = [part(c, "street_number"), part(c, "route")].filter(Boolean).join(" ");
    if (!/^\d{5}$/.test(postalCode) || !IDF.includes(postalCode.slice(0, 2)) || !city || !street) continue;
    const loc = { lat: r.geometry?.location?.lat, lng: r.geometry?.location?.lng };
    const where = isValidLatLng(loc) ? loc : point;
    const address = `${street}, ${postalCode} ${city}`.slice(0, 300);
    const zone = identifierZone(address);
    if (!zone || !coordsMatchZone(zone, where)) continue;
    const place = { address, lat: where.lat, lng: where.lng, postalCode, city };
    reverseCache.set(cacheKey, place);
    return place;
  }
  return fail(404, "place_not_found", "Aucune adresse trouvée à cette position.");
}
