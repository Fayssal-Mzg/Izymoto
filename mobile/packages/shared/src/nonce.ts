// Nonce de la connexion Apple (D-018) : valeur brute aléatoire gardée par l'appli et
// transmise à Firebase ; son empreinte SHA-256 (hexadécimale) est la seule valeur envoyée à Apple.

export interface NonceCrypto {
  getRandomBytes(length: number): Uint8Array;
  sha256Hex(value: string): Promise<string>;
}

export interface AppleNonce {
  raw: string;
  hashed: string;
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export async function createAppleNonce(crypto: NonceCrypto, byteLength = 32): Promise<AppleNonce> {
  const bytes = crypto.getRandomBytes(byteLength);
  if (bytes.length !== byteLength) throw new Error("Générateur aléatoire invalide");
  const raw = toHex(bytes);
  return { raw, hashed: await crypto.sha256Hex(raw) };
}
