// Téléphone du client (M4b1) : saisie et format français. Fonctions pures. La vérification par SMS
// est un lot distinct (M4b2) : ici, seul le format est contrôlé.

export const FRENCH_PHONE_ERROR = "Saisissez un numéro de mobile français valide (ex. 06 12 34 56 78).";

/**
 * Numéro de mobile français (06 / 07) saisi à la française ou en international -> forme E.164
 * « +33612345678 ». Renvoie null si le format n'est pas reconnu. Séparateurs admis : espaces, points,
 * tirets, parenthèses ; « (0) » après l'indicatif est toléré.
 */
export function normalizeFrenchPhone(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 40) return null;
  const compact = input.trim().replace(/[\s.\-()]/g, "");
  if (!/^\+?\d+$/.test(compact)) return null;
  let national: string;
  if (compact.startsWith("+33")) national = compact.slice(3);
  else if (compact.startsWith("0033")) national = compact.slice(4);
  else if (compact.startsWith("0")) national = compact.slice(1);
  else return null;
  // « +33 (0)6… » : le 0 de la forme nationale est facultatif après l'indicatif.
  if (national.length === 10 && national.startsWith("0")) national = national.slice(1);
  return /^[67]\d{8}$/.test(national) ? `+33${national}` : null;
}

/** Affichage lisible d'un numéro E.164 français (« +33 6 12 34 56 78 »), tel quel sinon. */
export function formatFrenchPhone(e164: string): string {
  const match = /^\+33([67])(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(e164);
  return match ? `+33 ${match[1]} ${match[2]} ${match[3]} ${match[4]} ${match[5]}` : e164;
}
