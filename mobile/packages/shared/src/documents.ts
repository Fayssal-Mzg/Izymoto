import { toDate } from "./rides";

// Documents du chauffeur (lot M3c, D-020 / D-023). Fonctions PURES : le serveur reste la source de
// vérité (verrou des documents validés, quota, contenu réel du fichier). L'appli ne fait que présenter
// l'état et refuser tôt ce que le serveur refuserait de toute façon.

// --- Miroir de lib/drivers/documents.ts (comparé par un test) ------------------------------------

export type DocKind = "identityCard" | "drivingLicense" | "vehicleRegistration" | "insurance" | "rib" | "motoPhoto";

export const DOC_KINDS: readonly DocKind[] = ["identityCard", "drivingLicense", "vehicleRegistration", "insurance", "rib", "motoPhoto"];

export const REQUIRED_DOCS: readonly DocKind[] = ["identityCard", "drivingLicense", "vehicleRegistration", "insurance", "rib"];

export const DOC_LABELS: Record<DocKind, string> = {
  identityCard: "Pièce d'identité",
  drivingLicense: "Permis A / A2 (recto-verso)",
  vehicleRegistration: "Carte grise de la moto",
  insurance: "Attestation d'assurance",
  rib: "RIB",
  motoPhoto: "Photo de la moto (optionnel)",
};

export const MAX_DOC_BYTES = 10 * 1024 * 1024;

export const isDocKind = (v: unknown): v is DocKind => typeof v === "string" && (DOC_KINDS as readonly string[]).includes(v);

// --- Fiche lue en direct ------------------------------------------------------------------------

export type StoredContentType = "image/jpeg" | "image/png" | "image/heic" | "application/pdf";
const STORED_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/heic", "application/pdf"];

// Ce que l'appli retient d'un document déposé : jamais le chemin Storage.
export interface DriverDocument {
  filename: string;
  uploadedAt: Date | null;
  contentType: StoredContentType | null;
}

export type DriverDocuments = Partial<Record<DocKind, DriverDocument>>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

// `drivers/{uid}.documents` -> documents connus ; une entrée sans `path` (chaîne non vide) n'existe pas.
export function hydrateDriverDocuments(raw: unknown): DriverDocuments {
  const out: DriverDocuments = {};
  if (!isRecord(raw)) return out;
  for (const kind of DOC_KINDS) {
    if (!hasOwn(raw, kind)) continue;
    const entry = raw[kind];
    if (!isRecord(entry) || typeof entry.path !== "string" || entry.path.length === 0) continue;
    out[kind] = {
      filename: typeof entry.filename === "string" ? entry.filename.slice(0, 200) : "",
      uploadedAt: toDate(entry.uploadedAt),
      contentType: typeof entry.contentType === "string" && STORED_TYPES.includes(entry.contentType) ? (entry.contentType as StoredContentType) : null,
    };
  }
  return out;
}

// --- Lignes de l'écran « Mes documents » --------------------------------------------------------

// L'écran « Mes documents » est ouvert aux chauffeurs actifs ET en attente (D-020) ; jamais aux autres.
// Il n'ouvre ni offres, ni course, ni notifications : ces accès restent réservés au statut actif.
export function canManageDocuments(gateKind: string | null | undefined): boolean {
  return gateKind === "active" || gateKind === "pending";
}

export type DocumentState = "missing" | "received" | "validated";

export const LOCKED_MESSAGE = "Contactez Izymoto pour remplacer un document validé.";

export interface DocumentRow {
  kind: DocKind;
  label: string;
  required: boolean;
  state: DocumentState;
  statusText: string;
  hint: string | null;
  canView: boolean;
  deposit: "add" | "replace" | "none";
  canDelete: boolean;
}

// JJ/MM/AAAA, heure de Paris.
export function formatDocumentDate(date: Date | null): string | null {
  if (!date || Number.isNaN(date.getTime())) return null;
  try {
    return date.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Paris" });
  } catch {
    const p2 = (n: number) => String(n).padStart(2, "0");
    return `${p2(date.getUTCDate())}/${p2(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
  }
}

// Une ligne par type, dans l'ordre du site. Statut serveur autre que active / pending : aucune ligne.
export function documentRows(documents: DriverDocuments, status: string): DocumentRow[] {
  if (status !== "active" && status !== "pending") return [];
  return DOC_KINDS.map((kind): DocumentRow => {
    const doc = documents[kind];
    const base = { kind, label: DOC_LABELS[kind], required: (REQUIRED_DOCS as readonly string[]).includes(kind) };
    if (!doc) {
      return { ...base, state: "missing", statusText: "À déposer", hint: null, canView: false, deposit: "add", canDelete: false };
    }
    if (status === "active") {
      return { ...base, state: "validated", statusText: "Validé", hint: LOCKED_MESSAGE, canView: true, deposit: "none", canDelete: false };
    }
    const date = formatDocumentDate(doc.uploadedAt);
    return {
      ...base,
      state: "received",
      statusText: date ? `Reçu le ${date} — en cours de vérification` : "Reçu — en cours de vérification",
      hint: null,
      canView: true,
      deposit: "replace",
      canDelete: true,
    };
  });
}

// « n sur 5 documents obligatoires reçus » (déposés, validés ou non).
export function requiredProgress(documents: DriverDocuments): { received: number; total: number; text: string } {
  const total = REQUIRED_DOCS.length;
  const received = REQUIRED_DOCS.filter((k) => documents[k] !== undefined).length;
  return { received, total, text: `${received} sur ${total} documents obligatoires reçus` };
}

// --- Sources, compression, contrôles locaux -----------------------------------------------------

export type DocumentSource = "camera" | "library" | "pdf";

// Pas de PDF pour la photo de la moto.
export function allowedSources(kind: DocKind): DocumentSource[] {
  return kind === "motoPhoto" ? ["camera", "library"] : ["camera", "library", "pdf"];
}

export const SOURCE_LABELS: Record<DocumentSource, string> = {
  camera: "Prendre une photo",
  library: "Choisir dans la galerie",
  pdf: "Choisir un PDF",
};

// Ré-encodage JPEG obligatoire de toute photo (supprime l'EXIF, dont la position). Premier passage ;
// si le fichier dépasse encore 10 Mo, second passage plus serré. Côté long ≤ `maxSide`, jamais
// d'agrandissement (garanti par les bornes de chargement d'expo-image-manipulator).
export const PHOTO_PASSES: readonly { maxSide: number; quality: number }[] = [
  { maxSide: 2000, quality: 0.7 },
  { maxSide: 1600, quality: 0.5 },
];

export type LocalFileCheck = { ok: true } | { ok: false; reason: "type" | "empty" | "too-big"; message: string };

export const MSG_BAD_TYPE = "Format non accepté (photo ou PDF).";
export const MSG_BAD_SIZE = "Fichier vide ou trop volumineux (10 Mo maximum).";
export const MSG_PDF_TOO_BIG = "Ce PDF dépasse 10 Mo. Choisissez un fichier plus léger.";
export const MSG_PHOTO_TOO_BIG = "Cette photo est trop volumineuse (10 Mo maximum) même compressée. Reprenez-la de plus près ou plus simplement.";

// Contrôle du fichier local avant tout appel serveur ; `size` est la taille MESURÉE sur le Blob.
export function checkLocalFile(kind: DocKind, contentType: unknown, size: unknown): LocalFileCheck {
  if (contentType !== "image/jpeg" && contentType !== "application/pdf") return { ok: false, reason: "type", message: MSG_BAD_TYPE };
  if (contentType === "application/pdf" && kind === "motoPhoto") return { ok: false, reason: "type", message: MSG_BAD_TYPE };
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) return { ok: false, reason: "empty", message: MSG_BAD_SIZE };
  if (size > MAX_DOC_BYTES) {
    return { ok: false, reason: "too-big", message: contentType === "application/pdf" ? MSG_PDF_TOO_BIG : MSG_PHOTO_TOO_BIG };
  }
  return { ok: true };
}

// --- Envoi : adresse et en-têtes imposés par le serveur -----------------------------------------

// Le dépôt et la lecture ne vont QUE vers le bucket Firebase de l'appli, en HTTPS. Format émis par le serveur
// (@google-cloud/storage v4, sans option « virtualHostedStyle » ni « cname ») : https://storage.googleapis.com/<bucket>/<objet>?….
// Le « / » qui suit l'hôte exclut `storage.googleapis.com.evil`, `storage.googleapis.com@evil`, le port et les
// identifiants ; le bucket absent ou mal formé refuse tout.
const BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,220}$/;
const URL_REST_RE = /^[^\s\\#]+$/;
export function isAllowedUploadUrl(url: unknown, bucket: unknown): url is string {
  if (typeof url !== "string" || url.length > 4096 || typeof bucket !== "string" || !BUCKET_RE.test(bucket)) return false;
  const prefix = `https://storage.googleapis.com/${bucket}/`;
  if (!url.startsWith(prefix) || url.length === prefix.length) return false;
  const rest = url.slice(prefix.length);
  if (!URL_REST_RE.test(rest)) return false;
  // Partie « objet » (avant « ? ») : ni segment « . » ou « .. », ni %2e, %2f, %5c, %00 (insensible à la casse), ni « \ ».
  // Les noms d'objet du serveur (`drivers/<uid>/<type>_<horodatage>_<type>.<ext>`, `driverUploads/<uid>/<uuid>`) n'en contiennent jamais ;
  // la partie après « ? » (signature, `X-Goog-Credential` avec %2F) n'est pas concernée.
  const objectPart = rest.split("?")[0] as string;
  if (objectPart.length === 0 || /%2e|%2f|%5c|%00/i.test(objectPart) || objectPart.includes("\\")) return false;
  return !objectPart.split("/").some((segment) => segment === "." || segment === "..");
}

const RANGE_RE = /^\d{1,12},\d{1,12}$/;

// En-têtes du PUT : seulement Content-Type (égal au type demandé) et x-goog-content-length-range, repris tels
// quels de la réponse du serveur. Jamais d'Authorization. `null` si la réponse du serveur ne convient pas.
export function uploadHeaders(serverHeaders: unknown, requestedType: string): Record<string, string> | null {
  if (!isRecord(serverHeaders)) return null;
  let type: string | null = null;
  let range: string | null = null;
  for (const [name, value] of Object.entries(serverHeaders)) {
    if (typeof value !== "string") return null;
    const key = name.toLowerCase();
    if (key === "content-type") type = value;
    else if (key === "x-goog-content-length-range") range = value;
  }
  if (type !== requestedType || range === null || !RANGE_RE.test(range)) return null;
  return { "Content-Type": type, "x-goog-content-length-range": range };
}

// --- Messages d'erreur --------------------------------------------------------------------------

export const MSG_PUT_FAILED = "Échec de l'envoi du fichier. Réessayez.";
export const MSG_UPLOAD_REFUSED = "Adresse d'envoi refusée. Réessayez plus tard.";
export const MSG_DOC_GENERIC = "Le document n'a pas pu être traité. Vérifiez votre connexion et réessayez.";

// Erreur détectée par l'appli elle-même (le message est déjà en français, prêt à afficher).
export class DocumentFlowError extends Error {
  constructor(public code: "LOCAL_FILE" | "PUT_FAILED" | "UPLOAD_REFUSED" | "BAD_SERVER_ANSWER" | "PREVIEW_FAILED", message: string) {
    super(message);
    this.name = "DocumentFlowError";
  }
}

const CODE_MESSAGES: Record<string, string> = {
  DOC_LOCKED: LOCKED_MESSAGE,
  RATE_LIMITED: "Trop de dépôts demandés. Réessayez dans une heure.",
  INVALID_CONTENT_TYPE: MSG_BAD_TYPE,
  INVALID_FILE_TYPE: MSG_BAD_TYPE,
  INVALID_SIZE: MSG_BAD_SIZE,
  INVALID_KIND: "Type de document inconnu.",
  UPLOAD_NOT_FOUND: "Envoi expiré, recommencez.",
  INVALID_UPLOAD: "Envoi expiré, recommencez.",
  UPLOAD_BUSY: "Réessayez dans un instant.",
  DRIVER_NOT_ALLOWED: "Votre compte ne permet pas de déposer de document.",
  NO_DRIVER: "Votre compte ne permet pas de déposer de document.",
  NO_DOCUMENT: "Document introuvable.",
};

// Erreur quelconque -> message affichable. Jamais de texte brut du serveur ni du SDK.
export function documentErrorMessage(error: unknown): string {
  if (error instanceof DocumentFlowError) return error.message;
  if (isRecord(error) && typeof error.status === "number") {
    const code = typeof error.code === "string" ? error.code : undefined;
    if (code && hasOwn(CODE_MESSAGES, code)) return CODE_MESSAGES[code] as string;
    if (error.status === 401) return "Votre session a expiré. Reconnectez-vous.";
    if (error.status === 429) return CODE_MESSAGES.RATE_LIMITED as string;
    if (error.status >= 500) return "Le serveur est momentanément indisponible. Réessayez dans un instant.";
  }
  return MSG_DOC_GENERIC;
}
