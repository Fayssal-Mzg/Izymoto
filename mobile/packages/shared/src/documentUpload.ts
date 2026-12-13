import { ApiError, apiRequest, type ApiRequest } from "./apiClient";
import {
  DocumentFlowError,
  MAX_DOC_BYTES,
  MSG_PUT_FAILED,
  MSG_UPLOAD_REFUSED,
  checkLocalFile,
  isAllowedUploadUrl,
  isDocKind,
  uploadHeaders,
  type DocKind,
} from "./documents";

// Envoi d'un document (lot M3c) : fichier local -> URL signée émise par le serveur -> finalisation serveur.
// Les dépendances (réseau, jeton) sont injectées : l'ordre des appels et les refus se testent sans téléphone.
// Chaque appel à izymoto.com porte le jeton Firebase ; le PUT vers Google Cloud Storage n'en porte JAMAIS
// (l'URL signée suffit), et aucun identifiant de compte n'est placé dans un corps (le serveur lit le jeton).

export interface BlobLike {
  size: number;
  close?: () => void;
}

export interface UploadResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  blob(): Promise<BlobLike>;
}

export type UploadFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: unknown }
) => Promise<UploadResponse>;

export interface UploadDeps {
  baseUrl: string;
  getIdToken: () => Promise<string>;
  fetchImpl: UploadFetch;
  // Bucket Firebase de l'appli (EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET) : seules ses URL signées sont suivies.
  storageBucket: string | undefined;
}

export interface DocumentFile {
  kind: DocKind;
  uri: string;
  contentType: string;
  filename: string;
}

const call = async <T>(deps: UploadDeps, method: ApiRequest["init"]["method"], path: string, body?: unknown): Promise<T> =>
  apiRequest<T>(deps.baseUrl, method, path, await deps.getIdToken(), body, deps.fetchImpl);

interface UploadSlot {
  uploadId: string;
  url: string;
  headers: unknown;
}

const isSlot = (v: unknown): v is UploadSlot =>
  typeof v === "object" && v !== null && typeof (v as UploadSlot).uploadId === "string" && typeof (v as UploadSlot).url === "string";

export async function uploadDocumentFile(deps: UploadDeps, file: DocumentFile): Promise<void> {
  if (!isDocKind(file.kind)) throw new DocumentFlowError("LOCAL_FILE", "Type de document inconnu.");
  const local = await deps.fetchImpl(file.uri);
  const blob = await local.blob();
  try {
    // Taille mesurée sur le fichier lui-même, avant tout appel au serveur.
    const check = checkLocalFile(file.kind, file.contentType, blob.size);
    if (!check.ok) throw new DocumentFlowError("LOCAL_FILE", check.message);

    // Aucun nouvel essai automatique : chaque demande d'URL compte dans le plafond horaire du serveur.
    const slot = await call<unknown>(deps, "POST", "/api/driver/documents/upload-url", {
      kind: file.kind,
      contentType: file.contentType,
      size: blob.size,
    });
    if (!isSlot(slot)) throw new DocumentFlowError("BAD_SERVER_ANSWER", MSG_UPLOAD_REFUSED);
    const headers = uploadHeaders(slot.headers, file.contentType);
    if (!isAllowedUploadUrl(slot.url, deps.storageBucket) || !headers) throw new DocumentFlowError("UPLOAD_REFUSED", MSG_UPLOAD_REFUSED);

    let put: UploadResponse;
    try {
      put = await deps.fetchImpl(slot.url, { method: "PUT", headers, body: blob });
    } catch {
      throw new DocumentFlowError("PUT_FAILED", MSG_PUT_FAILED);
    }
    if (!put.ok) throw new DocumentFlowError("PUT_FAILED", MSG_PUT_FAILED);

    try {
      await call(deps, "POST", "/api/driver/documents/finalize", { uploadId: slot.uploadId, kind: file.kind, filename: file.filename });
    } catch (error) {
      // Déjà finalisé (réponse perdue, rejeu) : le document est bien enregistré.
      if (!(error instanceof ApiError && error.code === "UPLOAD_ALREADY_USED")) throw error;
    }
  } finally {
    blob.close?.();
  }
}

export async function deleteDocumentFile(deps: UploadDeps, kind: DocKind): Promise<void> {
  if (!isDocKind(kind)) throw new DocumentFlowError("LOCAL_FILE", "Type de document inconnu.");
  await call(deps, "DELETE", "/api/driver/documents", { kind });
}

// URL de lecture signée (5 min) : à utiliser tout de suite, jamais conservée.
export async function fetchDocumentReadUrl(deps: UploadDeps, kind: DocKind): Promise<string> {
  if (!isDocKind(kind)) throw new DocumentFlowError("LOCAL_FILE", "Type de document inconnu.");
  const res = await call<{ url?: unknown }>(deps, "GET", `/api/driver/documents/${kind}`);
  // Même exigence que pour le dépôt : HTTPS vers Google Cloud Storage uniquement.
  if (typeof res.url !== "string" || !isAllowedUploadUrl(res.url, deps.storageBucket)) throw new DocumentFlowError("BAD_SERVER_ANSWER", "Le document n'a pas pu être ouvert. Réessayez.");
  return res.url;
}

export const MSG_PREVIEW_FAILED = "Cet aperçu n'a pas pu être affiché. Réessayez.";

// Aperçu d'une image : le lien signé est téléchargé EN MÉMOIRE (sans jeton, l'URL signée suffit, aucune réponse mise en cache
// par l'appli) puis converti en data URI, affichée telle quelle : ni Fresco ni le cache d'images du système ne gardent
// la pièce d'identité sur le disque. L'appelant libère la data URI à la fermeture de l'aperçu. Tout échec : message
// générique, jamais l'URL. `toDataUrl` est injecté (FileReader.readAsDataURL côté appli).
export async function fetchDocumentPreview(deps: UploadDeps, kind: DocKind, toDataUrl: (blob: BlobLike) => Promise<string>): Promise<string> {
  const url = await fetchDocumentReadUrl(deps, kind);
  let blob: BlobLike | null = null;
  try {
    const res = await deps.fetchImpl(url, { method: "GET", headers: { "Cache-Control": "no-store" } });
    if (!res.ok) throw new Error("http");
    blob = await res.blob();
    if (blob.size <= 0 || blob.size > MAX_DOC_BYTES) throw new Error("size");
    const dataUri = await toDataUrl(blob);
    if (typeof dataUri !== "string" || !/^data:image\/[a-z0-9.+-]+;base64,/i.test(dataUri)) throw new Error("type");
    return dataUri;
  } catch {
    throw new DocumentFlowError("PREVIEW_FAILED", MSG_PREVIEW_FAILED);
  } finally {
    blob?.close?.();
  }
}
