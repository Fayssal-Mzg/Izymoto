// Pays pour lesquels la vérification du téléphone par SMS est proposée (D-034, lot M4b2) : UE, GB, CH, NO, IS, LI, MC,
// AD, US, AE, SA, QA, KW, BH, OM, MA. Le serveur refuse les autres indicatifs de la même façon (lib/phone/countries.ts,
// même liste : un test compare les deux) ; le contrôle ici évite seulement un envoi inutile.
// « +1 » couvre aussi le Canada et des pays des Caraïbes (l'indicatif seul ne les distingue pas) ; les territoires
// français d'outre-mer (+262, +590, +594, +596) sont refusés.

export interface AllowedCountry {
  iso: string;
  dial: string; // chiffres seuls, sans « + »
}

export const ALLOWED_COUNTRIES: readonly AllowedCountry[] = [
  // Union européenne
  { iso: "AT", dial: "43" }, { iso: "BE", dial: "32" }, { iso: "BG", dial: "359" }, { iso: "HR", dial: "385" },
  { iso: "CY", dial: "357" }, { iso: "CZ", dial: "420" }, { iso: "DK", dial: "45" }, { iso: "EE", dial: "372" },
  { iso: "FI", dial: "358" }, { iso: "FR", dial: "33" }, { iso: "DE", dial: "49" }, { iso: "GR", dial: "30" },
  { iso: "HU", dial: "36" }, { iso: "IE", dial: "353" }, { iso: "IT", dial: "39" }, { iso: "LV", dial: "371" },
  { iso: "LT", dial: "370" }, { iso: "LU", dial: "352" }, { iso: "MT", dial: "356" }, { iso: "NL", dial: "31" },
  { iso: "PL", dial: "48" }, { iso: "PT", dial: "351" }, { iso: "RO", dial: "40" }, { iso: "SK", dial: "421" },
  { iso: "SI", dial: "386" }, { iso: "ES", dial: "34" }, { iso: "SE", dial: "46" },
  // Autres pays d'Europe
  { iso: "GB", dial: "44" }, { iso: "CH", dial: "41" }, { iso: "NO", dial: "47" }, { iso: "IS", dial: "354" },
  { iso: "LI", dial: "423" }, { iso: "MC", dial: "377" }, { iso: "AD", dial: "376" },
  // Hors Europe
  { iso: "US", dial: "1" }, { iso: "AE", dial: "971" }, { iso: "SA", dial: "966" }, { iso: "QA", dial: "974" },
  { iso: "KW", dial: "965" }, { iso: "BH", dial: "973" }, { iso: "OM", dial: "968" }, { iso: "MA", dial: "212" },
];

const BY_DIAL = new Map(ALLOWED_COUNTRIES.map((c) => [c.dial, c.iso]));

/** Code ISO du pays autorisé correspondant à un numéro E.164 (« +33612345678 » -> « FR »), ou null. */
export function allowedCountryOf(e164: string): string | null {
  const match = /^\+([1-9]\d{7,14})$/.exec(e164);
  if (!match) return null;
  const digits = match[1] ?? "";
  // Les indicatifs de la liste forment un ensemble sans préfixe commun : le premier trouvé (1 à 3 chiffres) est le bon.
  for (let len = 1; len <= 3; len += 1) {
    const iso = BY_DIAL.get(digits.slice(0, len));
    if (iso) return iso;
  }
  return null;
}

export const PHONE_COUNTRY_ERROR =
  "La vérification par SMS n'est pas disponible pour ce pays. Utilisez un numéro de France, d'Europe, du Royaume-Uni, de Suisse, des États-Unis, du Golfe ou du Maroc, ou contactez-nous.";

// Forme du numéro national (sans l'indicatif) pour les pays à longueur simple ; même table que le serveur.
const NATIONAL_SHAPES: Record<string, RegExp> = {
  "33": /^[1-79]\d{8}$/,
  "1": /^[2-9]\d{9}$/,
  "44": /^\d{9,10}$/,
  "34": /^\d{9}$/,
  "41": /^\d{9}$/,
  "212": /^\d{9}$/,
};

/** Le numéro E.164 appartient-il à un pays de la liste, avec une longueur plausible ? (même règle que le serveur) */
export function isAllowedPhone(e164: string): boolean {
  const iso = allowedCountryOf(e164);
  if (!iso) return false;
  const dial = ALLOWED_COUNTRIES.find((c) => c.iso === iso)?.dial ?? "";
  const shape = NATIONAL_SHAPES[dial];
  return shape ? shape.test(e164.slice(1 + dial.length)) : true;
}
