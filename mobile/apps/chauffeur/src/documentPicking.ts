import { Platform } from "react-native";
import * as ImagePicker from "expo-image-picker";
import * as DocumentPicker from "expo-document-picker";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { clearTemporaryFiles } from "./tempFiles";
import { MAX_DOC_BYTES, MSG_BAD_TYPE, PHOTO_PASSES, type DocKind, type DocumentSource } from "@izymoto/shared";

// Seul fichier de l'appli qui touche à la caméra, à la galerie, au sélecteur de PDF et au ré-encodage des
// photos (lot M3c). Il ne parle jamais au serveur : il rend un fichier local prêt à être envoyé par
// `uploadDocument` (qui contrôle encore une fois le type et la taille avant tout appel).

export interface PickedFile {
  uri: string;
  contentType: "image/jpeg" | "application/pdf";
  filename: string;
  // Tous les fichiers temporaires créés pour ce dépôt (original, passes de ré-encodage, copie du PDF) : à effacer
  // après l'envoi (`withTemporaryFilesCleared`), réussi ou non.
  temp: string[];
}

export type PickResult =
  | { status: "ok"; file: PickedFile }
  | { status: "cancelled" }
  // Permission de l'appareil photo refusée : `canAskAgain` faux = seuls les réglages du téléphone permettent de l'accorder.
  | { status: "denied"; canAskAgain: boolean }
  | { status: "error"; message: string };

const PHOTO_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ["images"],
  allowsEditing: false,
  quality: 1,
  // Aucune métadonnée demandée au sélecteur (position comprise) ; le ré-encodage ci-dessous les supprime de toute façon.
  exif: false,
  base64: false,
};

async function sizeOf(uri: string): Promise<number> {
  const blob = await (await fetch(uri)).blob();
  const size = blob.size;
  (blob as { close?: () => void }).close?.();
  return size;
}

// Ré-encodage JPEG OBLIGATOIRE de toute photo (appareil photo ou galerie, JPEG, HEIC ou PNG) : côté long ≤ 2000 px
// (jamais d'agrandissement : bornes de chargement), qualité 0,7. L'image est redessinée puis encodée à neuf : les
// balises EXIF d'origine (dont la position GPS) ne sont pas recopiées. Au-delà de 10 Mo : un second passage plus
// serré (1600 px, 0,5) depuis l'original. Le fichier d'origine n'est jamais envoyé.
export async function compressPhoto(uri: string, temp: string[]): Promise<string> {
  let result = uri;
  for (const pass of PHOTO_PASSES) {
    const context = ImageManipulator.manipulate(uri, { maxWidth: pass.maxSide, maxHeight: pass.maxSide });
    try {
      const image = await context.renderAsync();
      try {
        result = (await image.saveAsync({ format: SaveFormat.JPEG, compress: pass.quality, base64: false })).uri;
        temp.push(result);
      } finally {
        image.release();
      }
    } finally {
      context.release();
    }
    if ((await sizeOf(result)) <= MAX_DOC_BYTES) return result;
  }
  // Toujours trop lourde : `uploadDocument` la refusera avec un message, sans appel au serveur.
  return result;
}

async function photoFromAsset(kind: DocKind, asset: ImagePicker.ImagePickerAsset | undefined): Promise<PickResult> {
  if (!asset?.uri) return { status: "error", message: "La photo n'a pas pu être récupérée. Réessayez." };
  // La photo d'origine (copie dans le cache de l'appli) est effacée avec le reste ; un fichier de la galerie ne l'est jamais.
  const temp = [asset.uri];
  try {
    return { status: "ok", file: { uri: await compressPhoto(asset.uri, temp), contentType: "image/jpeg", filename: `${kind}.jpg`, temp } };
  } catch (error) {
    await clearTemporaryFiles(temp);
    console.warn("Photo : ré-encodage impossible", error);
    return { status: "error", message: "La photo n'a pas pu être préparée. Réessayez avec une autre photo." };
  }
}

// Type en cours de prise de photo : mémoire seule (aucun stockage), pour retrouver le résultat si Android a
// détruit l'écran pendant que l'appareil photo était ouvert.
let pendingKind: DocKind | null = null;

async function pickPhoto(kind: DocKind, source: "camera" | "library"): Promise<PickResult> {
  if (source === "camera") {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { status: "denied", canAskAgain: permission.canAskAgain };
    pendingKind = kind;
  }
  try {
    const result =
      source === "camera" ? await ImagePicker.launchCameraAsync(PHOTO_OPTIONS) : await ImagePicker.launchImageLibraryAsync({ ...PHOTO_OPTIONS, allowsMultipleSelection: false });
    if (result.canceled) return { status: "cancelled" };
    return await photoFromAsset(kind, result.assets[0]);
  } catch (error) {
    console.warn("Photo : sélecteur indisponible", error);
    return { status: "error", message: "L'appareil photo ou la galerie n'a pas pu s'ouvrir. Réessayez." };
  } finally {
    pendingKind = null;
  }
}

async function pickPdf(kind: DocKind): Promise<PickResult> {
  try {
    const result = await DocumentPicker.getDocumentAsync({ type: "application/pdf", copyToCacheDirectory: true, multiple: false });
    if (result.canceled) return { status: "cancelled" };
    const asset = result.assets[0];
    if (!asset?.uri) return { status: "error", message: "Le fichier n'a pas pu être récupéré. Réessayez." };
    const mime = asset.mimeType?.toLowerCase();
    const looksPdf = mime === "application/pdf" || ((!mime || mime === "application/octet-stream") && /\.pdf$/i.test(asset.name));
    if (!looksPdf) {
      await clearTemporaryFiles([asset.uri]);
      return { status: "error", message: MSG_BAD_TYPE };
    }
    return { status: "ok", file: { uri: asset.uri, contentType: "application/pdf", filename: asset.name?.slice(-200) || `${kind}.pdf`, temp: [asset.uri] } };
  } catch (error) {
    console.warn("PDF : sélecteur indisponible", error);
    return { status: "error", message: "Le sélecteur de fichiers n'a pas pu s'ouvrir. Réessayez." };
  }
}

export function pickDocument(kind: DocKind, source: DocumentSource): Promise<PickResult> {
  if (source === "pdf") return kind === "motoPhoto" ? Promise.resolve({ status: "error", message: MSG_BAD_TYPE } as PickResult) : pickPdf(kind);
  return pickPhoto(kind, source);
}

// Android : si le système a détruit l'écran pendant la prise de photo, le résultat est récupérable à la
// réouverture. Sans type connu (processus tué), la photo est abandonnée et l'utilisateur la reprend.
export async function recoverPendingPhoto(): Promise<{ kind: DocKind; result: PickResult } | "lost" | null> {
  if (Platform.OS !== "android") return null;
  try {
    const pending = await ImagePicker.getPendingResultAsync();
    if (!pending || !("canceled" in pending) || pending.canceled || !pending.assets?.length) return null;
    const kind = pendingKind;
    pendingKind = null;
    if (!kind) return "lost";
    return { kind, result: await photoFromAsset(kind, pending.assets[0]) };
  } catch {
    return null;
  }
}
