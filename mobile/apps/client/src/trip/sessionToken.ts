// Jeton de session de l'autocomplétion (contrat §3) : 8 à 64 caractères A-Za-z0-9_-, le même pour toute une saisie
// (suggestions puis détails), renouvelé après chaque choix.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
export const SESSION_TOKEN_LENGTH = 24;

/** `random` : octets aléatoires fournis par expo-crypto (au moins 24). */
export function makeSessionToken(random: Uint8Array): string {
  if (random.length < SESSION_TOKEN_LENGTH) throw new Error("Pas assez d'octets aléatoires.");
  let token = "";
  for (let i = 0; i < SESSION_TOKEN_LENGTH; i++) token += ALPHABET[(random[i] as number) % ALPHABET.length];
  return token;
}

export const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Saisie assez longue pour interroger le serveur (contrat : 2 à 200 caractères). */
export function searchableInput(input: string): string | null {
  const value = input.trim().replace(/\s+/g, " ");
  return value.length >= 2 && value.length <= 200 ? value : null;
}

export const AUTOCOMPLETE_DEBOUNCE_MS = 300;
