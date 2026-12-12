import { parseDeepLink } from "@izymoto/shared";
import { setPendingPath } from "../src/pending";

// Tout lien système (schéma izymoto-chauffeur:// ou lien universel https://izymoto.com/chauffeur/...)
// passe par la liste blanche : chemin inconnu ou paramètre invalide -> accueil.
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const target = parseDeepLink(path);
    setPendingPath(target);
    return target;
  } catch {
    return "/";
  }
}
