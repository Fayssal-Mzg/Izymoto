// Effacement des fichiers temporaires des documents (lot M3c, accord de Fayssal du 2026-12-13) : la photo
// ré-encodée, la copie du PDF et la photo d'origine peuvent contenir des données sensibles (pièce d'identité,
// RIB). Logique pure ; l'effacement réel est injecté (expo-file-system, côté appli).

// Vrai seulement pour un fichier situé DANS le cache de l'appli. Tout le reste (galerie, content://, ph://,
// autre dossier, traversée « .. », encodages détournés) est refusé : on n'efface jamais un fichier de l'utilisateur.
export function isInAppCache(uri: unknown, cacheUri: unknown): boolean {
  if (typeof uri !== "string" || typeof cacheUri !== "string" || !cacheUri.startsWith("file://")) return false;
  const base = cacheUri.endsWith("/") ? cacheUri : `${cacheUri}/`;
  if (!uri.startsWith(base) || uri.length === base.length) return false;
  const rest = uri.slice(base.length);
  if (/[\\?#\u0000-\u001f]/.test(rest)) return false;
  if (/%2e|%2f|%5c|%00/i.test(rest)) return false;
  return !rest.split("/").some((segment) => segment === ".." || segment === ".");
}

export type RemoveFile = (uri: string) => void | Promise<void>;

// Supprime chaque URI du cache (doublons ignorés, autres URI ignorées). Ne lève jamais : une suppression qui
// échoue n'a aucune conséquence sur le résultat de l'envoi. Renvoie le nombre de fichiers visés.
export async function removeTempFiles(uris: readonly (string | null | undefined)[], cacheUri: string, remove: RemoveFile): Promise<number> {
  const targets = [...new Set(uris.filter((u): u is string => typeof u === "string" && isInAppCache(u, cacheUri)))];
  for (const uri of targets) {
    try {
      await remove(uri);
    } catch {
      // absent, déjà supprimé ou verrouillé : sans conséquence
    }
  }
  return targets.length;
}

// Exécute `action` (l'envoi), puis efface les fichiers temporaires, que l'envoi ait réussi ou échoué.
// Le résultat ou l'erreur de `action` est renvoyé tel quel.
export async function withTempCleanup<T>(uris: readonly (string | null | undefined)[], cacheUri: string, remove: RemoveFile, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } finally {
    await removeTempFiles(uris, cacheUri, remove);
  }
}
