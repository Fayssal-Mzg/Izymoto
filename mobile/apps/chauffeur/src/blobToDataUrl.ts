import type { BlobLike } from "@izymoto/shared";

// Blob -> data URI en mémoire (FileReader, fourni par React Native) : aucun fichier écrit, aucun cache d'images.
export function blobToDataUrl(blob: BlobLike): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("lecture impossible"));
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("résultat inattendu")));
    reader.readAsDataURL(blob as unknown as Blob);
  });
}
