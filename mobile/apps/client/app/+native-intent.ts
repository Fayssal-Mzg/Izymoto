import { parseClientDeepLink } from "../src/deepLinks";
import { setPendingPath } from "../src/pending";

// Tout lien système (schéma izymoto-client:// ou izymoto-client-staging://) passe par la liste blanche de l'appli
// Client : chemin inconnu ou suspect -> accueil. Le lien ne fait que désigner un écran.
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const target = parseClientDeepLink(path);
    setPendingPath(target);
    return target;
  } catch {
    return "/";
  }
}
