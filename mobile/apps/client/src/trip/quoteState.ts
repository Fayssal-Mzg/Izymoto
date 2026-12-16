// Cycle de vie d'un devis (M4c). Le serveur fixe le prix et l'expiration (`expiresAt`, durée de vie de la
// configuration, 600 s par défaut) ; l'appli ne fait que redemander un devis avant l'expiration ou quand le serveur
// le demande. L'horloge du téléphone peut être fausse : l'échéance est calculée depuis l'heure de RÉCEPTION du devis
// et plafonnée à la durée de vie maximale, jamais lue brute dans `expiresAt`.

export const EXPIRY_MARGIN_MS = 5_000;
/** Durée de vie maximale d'un devis (défaut du contrat `quoteTtlSeconds`) : plafond de toute échéance et de tout délai. */
export const QUOTE_TTL_MS = 600_000;
const MIN_REFRESH_DELAY_MS = 1_000;

/**
 * Échéance en heure du téléphone. Avec `receivedAtMs` : durée de vie = `expiresAt` - réception si elle est
 * plausible (0 < durée <= plafond), sinon le plafond (téléphone en avance, en retard ou `expiresAt` absurde).
 * Sans `receivedAtMs` (compatibilité) : `expiresAt` lu tel quel.
 */
export function quoteDeadline(expiresAt: string | null, receivedAtMs?: number): number | null {
  if (!expiresAt) return null;
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at)) return null;
  if (receivedAtMs === undefined) return at;
  const lifetime = at - receivedAtMs;
  return receivedAtMs + (lifetime > 0 && lifetime <= QUOTE_TTL_MS ? lifetime : QUOTE_TTL_MS);
}

/** Le devis est (presque) expiré : il faut en demander un nouveau avant de commander. */
export function quoteExpired(expiresAt: string | null, nowMs: number, marginMs = EXPIRY_MARGIN_MS, receivedAtMs?: number): boolean {
  const deadline = quoteDeadline(expiresAt, receivedAtMs);
  return deadline !== null && nowMs >= deadline - marginMs;
}

/** Délai avant le renouvellement silencieux (1 s à la durée de vie maximale), ou null si le devis n'expire pas. */
export function refreshDelayMs(expiresAt: string | null, nowMs: number, receivedAtMs?: number): number | null {
  const deadline = quoteDeadline(expiresAt, receivedAtMs);
  if (deadline === null) return null;
  return Math.min(QUOTE_TTL_MS, Math.max(MIN_REFRESH_DELAY_MS, deadline - EXPIRY_MARGIN_MS - nowMs));
}

/** Message à afficher quand un nouveau devis a un autre prix que celui que le client avait vu. */
export function priceChangeNotice(previousCents: number | null, nextCents: number | null, format: (cents: number) => string): string | null {
  if (previousCents === null || nextCents === null || previousCents === nextCents) return null;
  return `Le prix a été mis à jour : ${format(nextCents)}.`;
}
