// Liens profonds de l'appli Client (M4b1, D-018). Fonctions pures, propres à l'appli Client.
//
// Règles : un lien n'accorde aucun droit et ne déclenche aucune action ; il désigne seulement un écran.
// Liste blanche de chemins ; tout le reste (chemin inconnu, hôte inconnu, schéma inconnu, segment suspect)
// mène à l'accueil. La requête et le fragment ne sont jamais lus : aucun jeton ne peut transiter par un lien.
// Aucun lien universel https dans ce lot : seuls les schémas de l'appli sont acceptés.

export const HOME_PATH = "/";

// Le schéma `-staging` n'est enregistré que par la variante staging de l'appli ; même liste blanche.
export const CLIENT_SCHEMES = ["izymoto-client", "izymoto-client-staging"];

// Écrans ouvrables par un lien (accueil exclu : c'est le repli).
const ROUTES: Record<string, string> = {
  compte: "/compte",
  aide: "/aide",
};

function segmentsOf(rawPath: string): string[] | null {
  const path = rawPath.split(/[?#]/, 1)[0] ?? "";
  const segments = path.split("/").filter((s) => s.length > 0);
  if (segments.length > 2) return null;
  if (segments.some((s) => !/^[A-Za-z0-9_-]+$/.test(s))) return null;
  return segments;
}

function routeOf(segments: string[]): string {
  const [first, ...rest] = segments;
  if (first === undefined || rest.length > 0) return HOME_PATH;
  return Object.prototype.hasOwnProperty.call(ROUTES, first) ? (ROUTES[first] as string) : HOME_PATH;
}

// URL entrante (schéma de l'appli) ou chemin interne -> chemin interne de la liste blanche.
export function parseClientDeepLink(url: unknown): string {
  if (typeof url !== "string" || url.length === 0 || url.length > 2048) return HOME_PATH;
  const trimmed = url.trim();
  // Chemin interne seul (« /aide », transmis par le routeur) : même liste blanche.
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    const segments = segmentsOf(trimmed);
    return segments ? routeOf(segments) : HOME_PATH;
  }
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i.exec(trimmed);
  if (!match) return HOME_PATH;
  const scheme = (match[1] ?? "").toLowerCase();
  if (!CLIENT_SCHEMES.includes(scheme)) return HOME_PATH;
  // izymoto-client://aide : « aide » est alors l'hôte du lien.
  const segments = segmentsOf(`${match[2] ?? ""}/${match[3] ?? ""}`);
  return segments ? routeOf(segments) : HOME_PATH;
}
