import { File, Paths } from "expo-file-system";
import { removeTempFiles, withTempCleanup } from "@izymoto/shared";

// Seul usage d'expo-file-system dans l'appli (accord de Fayssal du 2026-12-13) : effacer les fichiers
// temporaires des documents. Uniquement des fichiers du cache de l'appli (contrôle dans `isInAppCache`) ;
// jamais un fichier de la galerie. Fichier absent = rien à faire.
const removeFile = (uri: string) => {
  const file = new File(uri);
  if (file.exists) file.delete();
};

export const clearTemporaryFiles = (uris: readonly (string | null | undefined)[]) => removeTempFiles(uris, Paths.cache.uri, removeFile);

export const withTemporaryFilesCleared = <T>(uris: readonly (string | null | undefined)[], action: () => Promise<T>) =>
  withTempCleanup(uris, Paths.cache.uri, removeFile, action);
