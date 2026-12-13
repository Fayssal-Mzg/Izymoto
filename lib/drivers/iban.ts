// Validation et masquage de l'IBAN, du BIC et du titulaire (lot « IBAN journalisé »).
// Fonctions pures, utilisées par le serveur (source de vérité) et par le navigateur (confort de saisie).

const MAX_RAW_LENGTH = 200;

// Longueur exacte de l'IBAN par pays de la zone SEPA : UE (27) + IS, LI, NO, CH, GB, MC, SM, VA, AD.
const SEPA_IBAN_LENGTH: Record<string, number> = {
  AT: 20, BE: 16, BG: 22, HR: 21, CY: 28, CZ: 24, DK: 18, EE: 20, FI: 18, FR: 27, DE: 22, GR: 27, HU: 28,
  IE: 22, IT: 27, LV: 21, LT: 20, LU: 20, MT: 31, NL: 18, PL: 28, PT: 25, RO: 24, SK: 24, SI: 19, ES: 24, SE: 24,
  IS: 26, LI: 21, NO: 15, CH: 21, GB: 22, MC: 27, SM: 27, VA: 22, AD: 24,
};

export type IbanErrorCode = "INVALID_IBAN" | "IBAN_COUNTRY_NOT_ALLOWED";

export type IbanResult =
  | { ok: true; iban: string; country: string }
  | { ok: false; code: IbanErrorCode };

function mod97(iban: string): number {
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rest = 0;
  for (const ch of rearranged) {
    const v = ch >= "A" ? ch.charCodeAt(0) - 55 : ch.charCodeAt(0) - 48;
    rest = (v >= 10 ? rest * 100 + v : rest * 10 + v) % 97;
  }
  return rest;
}

// Espaces insécables (copier-coller depuis un PDF) ramenés à l'espace ; tout caractère hors ASCII imprimable
// est ensuite refusé AVANT la mise en majuscules (ß, ı, ſ, ﬁ se changeraient en lettres ASCII).
const normalizeSpaces = (v: string) => v.replace(/[\u00A0\u202F\u2009]/g, " ");
const isPrintableAscii = (v: string) => !/[^\x20-\x7E]/.test(v);

export function validateIban(value: unknown): IbanResult {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_RAW_LENGTH) {
    return { ok: false, code: "INVALID_IBAN" };
  }
  const spaced = normalizeSpaces(value);
  if (!isPrintableAscii(spaced)) return { ok: false, code: "INVALID_IBAN" };
  const iban = spaced.replace(/ /g, "").toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)) return { ok: false, code: "INVALID_IBAN" };
  const country = iban.slice(0, 2);
  const expected = SEPA_IBAN_LENGTH[country];
  if (expected === undefined) return { ok: false, code: "IBAN_COUNTRY_NOT_ALLOWED" };
  if (iban.length !== expected) return { ok: false, code: "INVALID_IBAN" };
  const key = iban.slice(2, 4);
  if (key === "00" || key === "01" || key === "99") return { ok: false, code: "INVALID_IBAN" };
  if (mod97(iban) !== 1) return { ok: false, code: "INVALID_IBAN" };
  return { ok: true, iban, country };
}

// BIC facultatif : chaîne vide acceptée. Renvoie la valeur normalisée, ou null si invalide.
export function normalizeBic(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > MAX_RAW_LENGTH) return null;
  const spaced = normalizeSpaces(value);
  if (!isPrintableAscii(spaced)) return null;
  const bic = spaced.replace(/ /g, "").toUpperCase();
  if (bic === "") return "";
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic) ? bic : null;
}

// Titulaire : 2 à 70 caractères, lettres (toutes langues), chiffres et ponctuation courante. Ni contrôle, ni < >.
export function normalizeHolder(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_RAW_LENGTH) return null;
  const holder = value.trim().replace(/ {2,}/g, " ");
  if (holder.length < 2 || holder.length > 70) return null;
  return /^[\p{L}\p{M}0-9 .,'’&()/-]+$/u.test(holder) ? holder : null;
}

// IBAN masqué : 4 premiers + 4 derniers caractères (« FR76 •••• 0189 »), ou seulement les 4 derniers
// (« •••• 0189 ») sous 20 caractères. Valeur illisible, trop courte (< 15) ou trop longue (> 34) → null.
// Copie à l'identique de mobile/packages/shared/src/earnings.ts (maskIban) : à garder synchronisées.
export function maskIban(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 200) return null;
  const raw = value.replace(/\s+/g, "");
  if (raw.length < 15 || raw.length > 34 || !/^[A-Za-z0-9]+$/.test(raw)) return null;
  const clean = raw.toUpperCase();
  return clean.length < 20 ? `•••• ${clean.slice(-4)}` : `${clean.slice(0, 4)} •••• ${clean.slice(-4)}`;
}

// Seulement les 4 derniers caractères (e-mail de notification).
export function lastFour(iban: string): string {
  return `•••• ${iban.slice(-4)}`;
}
