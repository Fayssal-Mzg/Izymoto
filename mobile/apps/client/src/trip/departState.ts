// Départ pré-rempli par la position (retour de Fayssal) : adresse exacte donnée par le serveur (`reverse`), jamais
// « Ma position ». Briques pures : quand résoudre, quel texte d'invite afficher.

export type Position = { latitude: number; longitude: number };

/** Clé de position à ~110 m : une même clé ne relance pas le géocodage inverse (limite de débit, coût Google). */
export const positionKey = (p: Position): string => `${p.latitude.toFixed(3)},${p.longitude.toFixed(3)}`;

/**
 * Clé à résoudre maintenant, ou null : départ déjà choisi, pas de position, résolution en cours, ou même position
 * déjà tentée (réussie ou non : pas de boucle d'appels).
 */
export function departKeyToResolve(args: { hasDepart: boolean; position: Position | null; lastKey: string | null; busy: boolean }): string | null {
  if (args.hasDepart || args.busy || !args.position) return null;
  const key = positionKey(args.position);
  return key === args.lastKey ? null : key;
}

export const DEPART_PLACEHOLDER_MANUAL = "Saisissez votre départ";
export const DEPART_PLACEHOLDER_LOADING = "Recherche de votre adresse…";

/** Invite du champ départ vide : recherche en cours seulement si une position est en cours de résolution. */
export function departPlaceholder(args: { resolving: boolean }): string {
  return args.resolving ? DEPART_PLACEHOLDER_LOADING : DEPART_PLACEHOLDER_MANUAL;
}
