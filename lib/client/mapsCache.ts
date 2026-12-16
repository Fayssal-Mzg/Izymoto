// Cache mémoire (par instance serveur) des réponses Google Maps, pour tenir le budget (D-034) :
// seules les réponses réussies sont gardées, durée limitée, taille bornée.

interface Entry<T> { value: T; expiresAt: number }

export class TtlCache<T> {
  private map = new Map<string, Entry<T>>();
  constructor(private ttlMs: number, private maxEntries: number) {}

  get(key: string, now = Date.now()): T | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expiresAt <= now) {
      this.map.delete(key);
      return undefined;
    }
    return e.value;
  }

  set(key: string, value: T, now = Date.now()): void {
    if (this.map.size >= this.maxEntries) {
      for (const [k, e] of this.map) if (e.expiresAt <= now) this.map.delete(k);
      if (this.map.size >= this.maxEntries) this.map.delete(this.map.keys().next().value as string);
    }
    this.map.set(key, { value, expiresAt: now + this.ttlMs });
  }

  clear(): void {
    this.map.clear();
  }
}

const HOUR = 3_600_000;
export const reverseCache = new TtlCache<unknown>(24 * HOUR, 2000);
export const detailsCache = new TtlCache<unknown>(24 * HOUR, 2000);
export const routeCache = new TtlCache<unknown>(15 * 60_000, 1000);

export function resetMapsCachesForTests(): void {
  reverseCache.clear();
  detailsCache.clear();
  routeCache.clear();
}

// Arrondi à une grille de `step` degrés (0,00025 ≈ 25 m ; 0,001 ≈ 110 m).
export const snap = (v: number, step: number): number => Math.round(v / step) * step;
