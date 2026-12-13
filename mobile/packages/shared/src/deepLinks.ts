// Lecture des liens profonds (lot M1b). Fonctions pures, sans accès au réseau ni à l'appli.
//
// Règles : un lien n'accorde aucun droit et ne déclenche aucune action ; il désigne seulement
// un écran. Liste blanche de chemins ; `bookingId` validé ; tout le reste (chemin inconnu,
// paramètre invalide, hôte inconnu, requête, fragment) mène à l'accueil. La requête et le
// fragment ne sont jamais lus : aucun jeton ne peut transiter par un lien.

export const HOME_PATH = "/";
export const MY_RIDES_PATH = "/mes-courses";

const BOOKING_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
// Le schéma `-staging` n'est enregistré que par la variante staging de l'appli ; même liste blanche.
const CUSTOM_SCHEMES = ["izymoto-chauffeur", "izymoto-chauffeur-staging"];
const UNIVERSAL_HOSTS = ["izymoto.com"];

export const isValidBookingId = (value: unknown): value is string =>
  typeof value === "string" && BOOKING_ID_RE.test(value);

export const coursePath = (bookingId: string): string =>
  isValidBookingId(bookingId) ? `/course/${bookingId}` : HOME_PATH;

// Découpe « chemin » en segments, sans requête ni fragment ; null si un segment est suspect.
function segmentsOf(rawPath: string): string[] | null {
  const path = rawPath.split(/[?#]/, 1)[0] ?? "";
  const segments = path.split("/").filter((s) => s.length > 0);
  if (segments.length > 4) return null;
  if (segments.some((s) => !/^[A-Za-z0-9_-]+$/.test(s))) return null;
  return segments;
}

// Segments (sans éventuel préfixe « chauffeur ») -> chemin interne de l'appli.
function routeOf(segmentsIn: string[]): string {
  const segments = segmentsIn[0] === "chauffeur" ? segmentsIn.slice(1) : segmentsIn;
  const [first, second, ...rest] = segments;
  if (first === undefined) return HOME_PATH;
  if (rest.length > 0) return HOME_PATH;
  if (second === undefined) {
    return first === "profil" ? "/profil" : HOME_PATH;
  }
  if (first === "course" || first === "courses" || first === "mes-courses") return coursePath(second);
  return HOME_PATH;
}

// URL entrante (schéma de l'appli ou lien universel) -> chemin interne de la liste blanche.
export function parseDeepLink(url: unknown): string {
  if (typeof url !== "string" || url.length === 0 || url.length > 2048) return HOME_PATH;
  const trimmed = url.trim();
  // Chemin interne seul (« /course/ID », transmis par le routeur) : même liste blanche.
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    const segments = segmentsOf(trimmed);
    return segments && segments[1] !== "inscription" ? routeOf(segments) : HOME_PATH;
  }
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i.exec(trimmed);
  if (!match) return HOME_PATH;
  const scheme = (match[1] ?? "").toLowerCase();
  const authority = match[2] ?? "";
  const pathPart = match[3] ?? "";

  if (scheme === "https") {
    // Pas d'identifiants ni de port dans l'hôte ; hôte exact.
    if (!UNIVERSAL_HOSTS.includes(authority.toLowerCase())) return HOME_PATH;
    const segments = segmentsOf(pathPart);
    // Seul l'espace /chauffeur est ouvert dans l'appli ; l'inscription reste sur le site.
    if (!segments || segments[0] !== "chauffeur" || segments[1] === "inscription") return HOME_PATH;
    return routeOf(segments);
  }
  if (CUSTOM_SCHEMES.includes(scheme)) {
    // izymoto-chauffeur://course/ID : « course » est alors l'hôte du lien.
    const segments = segmentsOf(`${authority}/${pathPart}`);
    return segments ? routeOf(segments) : HOME_PATH;
  }
  return HOME_PATH;
}

// Données d'une notification (`{ type, bookingId }`, lots 2.3 et M3f) -> chemin interne.
// « Nouvelle course » et « rappel avant départ » ouvrent la course ; « course annulée » ouvre « Mes
// courses » (la course y figure « Annulée ») ; le reste ouvre l'accueil. Aucun toucher ne déclenche d'action.
export function pathFromNotificationData(data: unknown): string {
  if (typeof data !== "object" || data === null) return HOME_PATH;
  const { type, bookingId } = data as { type?: unknown; bookingId?: unknown };
  if (!isValidBookingId(bookingId)) return HOME_PATH;
  if (type === "ride_available" || type === "ride_reminder") return coursePath(bookingId);
  if (type === "ride_cancelled") return MY_RIDES_PATH;
  return HOME_PATH;
}
