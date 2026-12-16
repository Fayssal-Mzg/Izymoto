import { readPlaceRef, type PlaceRef, type TripPoint } from "../api/types";

// Dernières adresses (stockage local, 10 au plus, par compte). Aucune adresse n'est envoyée au serveur pour cela.

export const RECENTS_MAX = 10;
export const RECENTS_KEY = "izymoto.client.recent.places.";

const key = (p: TripPoint) => p.address.trim().toLowerCase();

// Un `reverseId` expire en 1 h et un `rideId` ne vaut que pour la relance en cours (M4f) : ni l'un ni l'autre n'est conservé. `placeId` et `shortcutId` le sont.
const storableRef = (ref: PlaceRef | undefined): PlaceRef | undefined => (ref && !("reverseId" in ref) && !("rideId" in ref) ? ref : undefined);

export function addRecent(list: readonly TripPoint[], point: TripPoint, max = RECENTS_MAX): TripPoint[] {
  const previous = list.find((p) => key(p) === key(point));
  // Un nom déjà mémorisé n'est pas perdu quand la même adresse revient sans nom.
  const name = point.name || previous?.name;
  const ref = storableRef(point.ref) ?? previous?.ref;
  const clean: TripPoint = { address: point.address.trim(), lat: point.lat, lng: point.lng, ...(name ? { name } : {}), ...(ref ? { ref } : {}) };
  return [clean, ...list.filter((p) => key(p) !== key(clean))].slice(0, max);
}

/** Relit le stockage : toute entrée mal formée est ignorée (jamais d'erreur). */
export function parseRecents(raw: string | null | undefined, max = RECENTS_MAX): TripPoint[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: TripPoint[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    if (typeof p.address !== "string" || !p.address.trim() || p.address.length > 300) continue;
    if (typeof p.lat !== "number" || typeof p.lng !== "number" || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
    if (Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) continue;
    const ref = storableRef(readPlaceRef(p.ref));
    out.push({ address: p.address, lat: p.lat, lng: p.lng, ...(typeof p.name === "string" ? { name: p.name.slice(0, 120) } : {}), ...(ref ? { ref } : {}) });
    if (out.length >= max) break;
  }
  return out;
}

export function serializeRecents(list: readonly TripPoint[]): string {
  return JSON.stringify(list.slice(0, RECENTS_MAX));
}
