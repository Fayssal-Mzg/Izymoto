// Cycle de vie d'un devis (M4c). Le serveur fixe le prix et l'expiration (`expiresAt`, TTL de la configuration) ;
// l'appli ne fait que redemander un devis avant l'expiration ou quand le serveur le demande.

export const EXPIRY_MARGIN_MS = 5_000;
const MIN_REFRESH_DELAY_MS = 1_000;

/** Le devis est (presque) expiré : il faut en demander un nouveau avant de commander. */
export function quoteExpired(expiresAt: string | null, nowMs: number, marginMs = EXPIRY_MARGIN_MS): boolean {
  if (!expiresAt) return false;
  const at = Date.parse(expiresAt);
  return Number.isFinite(at) && nowMs >= at - marginMs;
}

/** Délai avant le renouvellement silencieux, ou null si le devis n'expire pas. */
export function refreshDelayMs(expiresAt: string | null, nowMs: number): number | null {
  if (!expiresAt) return null;
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return null;
  return Math.max(MIN_REFRESH_DELAY_MS, at - EXPIRY_MARGIN_MS - nowMs);
}

/** Message à afficher quand un nouveau devis a un autre prix que celui que le client avait vu. */
export function priceChangeNotice(previousCents: number | null, nextCents: number | null, format: (cents: number) => string): string | null {
  if (previousCents === null || nextCents === null || previousCents === nextCents) return null;
  return `Le prix a été mis à jour : ${format(nextCents)}.`;
}
