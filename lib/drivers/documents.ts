// Constantes et détection du type réel des documents chauffeur.
// Module pur (aucun import de SDK) : partagé par le navigateur et les routes serveur.

export type DocKind =
  | "identityCard"
  | "drivingLicense"
  | "vehicleRegistration"
  | "insurance"
  | "rib"
  | "motoPhoto";

export const DOC_KINDS: readonly DocKind[] = [
  "identityCard",
  "drivingLicense",
  "vehicleRegistration",
  "insurance",
  "rib",
  "motoPhoto",
];

export const REQUIRED_DOCS: DocKind[] = [
  "identityCard",
  "drivingLicense",
  "vehicleRegistration",
  "insurance",
  "rib",
];

export const DOC_LABELS: Record<DocKind, string> = {
  identityCard: "Pièce d'identité",
  drivingLicense: "Permis A / A2 (recto-verso)",
  vehicleRegistration: "Carte grise de la moto",
  insurance: "Attestation d'assurance",
  rib: "RIB",
  motoPhoto: "Photo de la moto (optionnel)",
};

export const MAX_DOC_BYTES = 10 * 1024 * 1024;

export type DocContentType = "image/jpeg" | "image/png" | "image/heic" | "application/pdf";

export const DOC_EXTENSIONS: Record<DocContentType, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/heic": "heic",
  "application/pdf": "pdf",
};

export const isDocKind = (v: unknown): v is DocKind =>
  typeof v === "string" && (DOC_KINDS as readonly string[]).includes(v);

export const isDocContentType = (v: unknown): v is DocContentType =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(DOC_EXTENSIONS, v);

const startsWith = (b: Uint8Array, sig: number[]) => b.length >= sig.length && sig.every((x, i) => b[i] === x);
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...Array.from(b.subarray(from, to)));

const HEIC_BRANDS = new Set(["heic", "heix", "mif1", "msf1"]);

// Type réel d'après les premiers octets (16 suffisent), jamais d'après le type déclaré.
export function detectDocType(bytes: Uint8Array): DocContentType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf";
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp" && HEIC_BRANDS.has(ascii(bytes, 8, 12))) return "image/heic";
  return null;
}
