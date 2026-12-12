// Offres masquées (lot M3) : refuser une offre est un masquage LOCAL, par appareil et par
// compte ; le serveur n'en sait rien. Fonctions pures (le stockage AsyncStorage est ailleurs).

export type HiddenRides = Record<string, number>; // bookingId -> date du masquage (ms)

export const HIDDEN_MAX_ENTRIES = 200;
export const HIDDEN_PARSE_MAX = 500;
const ID_RE = /^[A-Za-z0-9_-]{1,200}$/;

// Lecture tolérante du stockage : tout ce qui n'est pas un objet { id: nombre } est ignoré.
export function parseHidden(raw: string | null | undefined): HiddenRides {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const entries: [string, number][] = [];
    for (const [id, at] of Object.entries(value)) {
      if (ID_RE.test(id) && typeof at === "number" && Number.isFinite(at)) entries.push([id, at]);
    }
    // Plafond de lecture : un stockage corrompu ou gonflé ne coûte jamais plus que les plus récentes.
    entries.sort((a, b) => b[1] - a[1]);
    return Object.fromEntries(entries.slice(0, HIDDEN_PARSE_MAX));
  } catch {
    return {};
  }
}

export function hideRide(hidden: HiddenRides, bookingId: string, now = Date.now()): HiddenRides {
  if (!ID_RE.test(bookingId)) return hidden;
  const next = { ...hidden, [bookingId]: now };
  const ids = Object.keys(next);
  if (ids.length <= HIDDEN_MAX_ENTRIES) return next;
  // Plafond : on garde les plus récents.
  ids.sort((a, b) => (next[b] ?? 0) - (next[a] ?? 0));
  return Object.fromEntries(ids.slice(0, HIDDEN_MAX_ENTRIES).map((id) => [id, next[id] as number]));
}

export function filterHidden<T extends { id: string }>(rides: T[], hidden: HiddenRides): T[] {
  return rides.filter((r) => !Object.hasOwn(hidden, r.id));
}

// Purge simple : une entrée dont la course n'est plus dans le pool n'a plus d'utilité.
// À n'appeler qu'avec une liste complète issue du serveur (pas pendant un chargement).
export function purgeHidden(hidden: HiddenRides, poolIds: string[]): HiddenRides {
  const present = new Set(poolIds);
  const out: HiddenRides = {};
  for (const [id, at] of Object.entries(hidden)) if (present.has(id)) out[id] = at;
  return out;
}
