// Téléphone du client (M4b1) : saisie, format et affichage. Fonctions pures. D-030 : les numéros étrangers sont
// acceptés (clientèle internationale des hôtels). La vérification par SMS est un lot distinct (M4b2) : ici,
// seul le format est contrôlé. Stockage en E.164 (« +33612345678 »).

export const PHONE_ERROR = "Saisissez un numéro de téléphone valide, avec l'indicatif du pays (ex. 06 12 34 56 78 ou +44 7911 123456).";

export const DEFAULT_DIAL_CODE = "+33";

// Courte liste en tête du sélecteur ; l'indicatif reste modifiable librement.
export const DIAL_CODES: { label: string; code: string }[] = [
  { label: "France", code: "+33" },
  { label: "Royaume-Uni", code: "+44" },
  { label: "États-Unis / Canada", code: "+1" },
  { label: "Émirats arabes unis", code: "+971" },
  { label: "Arabie saoudite", code: "+966" },
  { label: "Qatar", code: "+974" },
  { label: "Maroc", code: "+212" },
  { label: "Suisse", code: "+41" },
  { label: "Belgique", code: "+32" },
  { label: "Allemagne", code: "+49" },
  { label: "Espagne", code: "+34" },
  { label: "Italie", code: "+39" },
];

/** Indicatif saisi librement : « + » puis 1 à 4 chiffres, sans 0 initial. Renvoie « +NN » ou null. */
export function normalizeDialCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 10) return null;
  const compact = input.trim().replace(/[\s.\-()]/g, "");
  return /^\+[1-9]\d{0,3}$/.test(compact) ? compact : null;
}

const SEPARATORS = /[\s.\-()]/g;

// France : mobiles (06, 07) et fixes (01 à 05, 09) ; les 08 (numéros spéciaux) sont refusés.
const FRENCH_NATIONAL_RE = /^[1-79]\d{8}$/;

function isE164(value: string): boolean {
  // « + », premier chiffre non nul, 8 à 15 chiffres au total (norme E.164).
  return /^\+[1-9]\d{7,14}$/.test(value);
}

/**
 * Numéro saisi -> E.164, ou null si le format n'est pas reconnu.
 * - Saisie internationale (« + » ou « 00 » en tête) : l'indicatif vient de la saisie ; un numéro +33 suit les
 *   règles françaises (0 facultatif après l'indicatif, fixe ou mobile).
 * - Saisie nationale (sans « + ») : l'indicatif choisi (`dialCode`, +33 par défaut) est ajouté ; un 0 de
 *   ligne nationale est retiré, sauf pour l'Italie (+39) où il fait partie du numéro.
 * Séparateurs admis : espaces, points, tirets, parenthèses.
 */
export function normalizePhone(input: unknown, dialCode: string = DEFAULT_DIAL_CODE): string | null {
  if (typeof input !== "string" || input.length > 40) return null;
  const compact = input.trim().replace(SEPARATORS, "");
  if (!/^\+?\d+$/.test(compact)) return null;
  let international: string | null = null;
  if (compact.startsWith("+")) international = compact;
  else if (compact.startsWith("00")) international = `+${compact.slice(2)}`;
  if (international) return finishE164(international);
  const dial = normalizeDialCode(dialCode);
  if (!dial) return null;
  if (dial === "+33") return finishE164(`+33${compact}`);
  const national = dial !== "+39" && compact.startsWith("0") ? compact.slice(1) : compact;
  return finishE164(`${dial}${national}`);
}

function finishE164(candidate: string): string | null {
  if (candidate.startsWith("+33")) {
    let national = candidate.slice(3);
    // « +33 (0)6… » : le 0 de la forme nationale est facultatif après l'indicatif.
    if (national.length === 10 && national.startsWith("0")) national = national.slice(1);
    // Saisie nationale « 06… » : le 0 initial a été conservé derrière +33.
    return FRENCH_NATIONAL_RE.test(national) ? `+33${national}` : null;
  }
  return isE164(candidate) ? candidate : null;
}

/** Affichage lisible : « +33 6 12 34 56 78 » pour la France, le numéro E.164 tel quel sinon. */
export function formatPhone(e164: string): string {
  const match = /^\+33([1-79])(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(e164);
  return match ? `+33 ${match[1]} ${match[2]} ${match[3]} ${match[4]} ${match[5]}` : e164;
}

const E164_RE = /^\+[1-9]\d{7,14}$/;

/** Numéro stocké en E.164 valide (« + », 8 à 15 chiffres) : forme exigée pour un numéro vérifié. */
export const isStoredE164 = (value: unknown): value is string => typeof value === "string" && E164_RE.test(value);

/**
 * Même normalisation que le serveur (lib/phone/e164.ts, `toE164`) pour les numéros DÉJÀ STOCKÉS : « + », « 00 » ou
 * forme nationale française « 0X XX XX XX XX ». Une saisie sans indicatif ni zéro initial (« 6 12 34 56 78 ») n'est
 * PAS reconnue ici (contrairement à `normalizePhone`) : le serveur ne la reconnaît pas non plus.
 */
export function toServerE164(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const compact = raw.trim().replace(SEPARATORS, "");
  if (!/^\+?\d+$/.test(compact)) return null;
  let candidate: string | null = null;
  if (compact.startsWith("+")) candidate = compact;
  else if (compact.startsWith("00")) candidate = `+${compact.slice(2)}`;
  else if (/^0[1-9]\d{8}$/.test(compact)) candidate = `+33${compact.slice(1)}`;
  if (!candidate) return null;
  if (/^\+330[1-9]\d{8}$/.test(candidate)) candidate = `+33${candidate.slice(4)}`;
  return E164_RE.test(candidate) ? candidate : null;
}
