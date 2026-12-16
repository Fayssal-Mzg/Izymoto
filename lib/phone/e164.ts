// Téléphones côté serveur : normalisation E.164 et comparaison (D-003). Les numéros étrangers sont acceptés
// (D-030) : comparer les 9 derniers chiffres rapprochait à tort deux numéros de pays différents.

const SEPARATORS = /[\s.\-()]/g;
const E164 = /^\+[1-9]\d{7,14}$/;

export const isE164 = (value: unknown): value is string => typeof value === "string" && E164.test(value);

/**
 * Numéro -> E.164, ou null si l'indicatif ne se déduit pas. Reconnus : « +… », « 00… » et la forme nationale
 * française « 0X XX XX XX XX » (anciens profils). Toute autre saisie sans indicatif reste ambiguë : null.
 */
export function toE164(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const compact = raw.trim().replace(SEPARATORS, "");
  if (!/^\+?\d+$/.test(compact)) return null;
  let candidate: string | null = null;
  if (compact.startsWith("+")) candidate = compact;
  else if (compact.startsWith("00")) candidate = `+${compact.slice(2)}`;
  else if (/^0[1-9]\d{8}$/.test(compact)) candidate = `+33${compact.slice(1)}`;
  if (!candidate) return null;
  // « +33 (0)6… » : le 0 de la forme nationale après l'indicatif français est ignoré.
  if (/^\+330[1-9]\d{8}$/.test(candidate)) candidate = `+33${candidate.slice(4)}`;
  return E164.test(candidate) ? candidate : null;
}

const lastDigits = (value: unknown): string | null => {
  const digits = typeof value === "string" ? value.replace(/\D/g, "") : "";
  return digits.length >= 9 ? digits.slice(-9) : null;
};

/**
 * Deux téléphones désignent-ils la même ligne ? E.164 des deux côtés quand il se déduit ; sinon, repli sur les
 * 9 derniers chiffres (données anciennes sans indicatif), comme avant. Jamais vrai si un côté est vide.
 */
export function samePhone(a: unknown, b: unknown): boolean {
  const ea = toE164(a);
  const eb = toE164(b);
  if (ea && eb) return ea === eb;
  const la = lastDigits(a);
  const lb = lastDigits(b);
  return la !== null && la === lb;
}
