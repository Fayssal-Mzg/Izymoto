// Raccourcis de l'accueil (M4c-0, D-027). Coordonnées fixes des aéroports et gares : repères d'affichage et de
// pré-remplissage seulement. Le prix, l'itinéraire et la validité d'un trajet sont toujours calculés par le
// serveur (lots suivants) ; aucune logique tarifaire ici.

export type Coordinates = { latitude: number; longitude: number };

export type ShortcutId = "home" | "work" | "cdg" | "orly" | "gare-du-nord" | "gare-de-lyon";

export type Shortcut =
  | { id: "home" | "work"; label: string; kind: "saved" }
  | { id: Exclude<ShortcutId, "home" | "work">; label: string; kind: "place"; name: string; address: string; coordinates: Coordinates };

/** Centre de Paris : carte de repli quand la position n'est pas connue. */
export const PARIS_CENTER: Coordinates = { latitude: 48.8566, longitude: 2.3522 };

export const AIRPORTS_AND_STATIONS = {
  cdg: { name: "Aéroport Paris-Charles de Gaulle", address: "Aéroport Paris-Charles de Gaulle, 95700 Roissy-en-France", coordinates: { latitude: 49.0097, longitude: 2.5479 } },
  orly: { name: "Aéroport Paris-Orly", address: "Aéroport Paris-Orly, 94390 Orly", coordinates: { latitude: 48.7262, longitude: 2.3652 } },
  "gare-du-nord": { name: "Gare du Nord", address: "Gare du Nord, 18 Rue de Dunkerque, 75010 Paris", coordinates: { latitude: 48.8809, longitude: 2.3553 } },
  "gare-de-lyon": { name: "Gare de Lyon", address: "Gare de Lyon, Place Louis-Armand, 75012 Paris", coordinates: { latitude: 48.8443, longitude: 2.3744 } },
} as const;

export const SHORTCUTS: readonly Shortcut[] = [
  { id: "home", label: "Domicile", kind: "saved" },
  { id: "work", label: "Travail", kind: "saved" },
  { id: "cdg", label: "CDG", kind: "place", ...AIRPORTS_AND_STATIONS.cdg },
  { id: "orly", label: "Orly", kind: "place", ...AIRPORTS_AND_STATIONS.orly },
  { id: "gare-du-nord", label: "Gare du Nord", kind: "place", ...AIRPORTS_AND_STATIONS["gare-du-nord"] },
  { id: "gare-de-lyon", label: "Gare de Lyon", kind: "place", ...AIRPORTS_AND_STATIONS["gare-de-lyon"] },
];

/**
 * Suite donnée au toucher d'une puce. Domicile / Travail dépendent des lieux enregistrés (lus par l'API) ; un lieu
 * fixe devient la destination du trajet (adresse normalisée à code postal, coordonnées en constantes).
 */
export type ShortcutAction =
  | { type: "saved"; kind: "home" | "work" }
  | { type: "search"; destination: { name: string; address: string; lat: number; lng: number; ref: { shortcutId: string } } };

export function shortcutAction(shortcut: Shortcut): ShortcutAction {
  if (shortcut.kind === "saved") return { type: "saved", kind: shortcut.id };
  const { latitude, longitude } = shortcut.coordinates;
  return { type: "search", destination: { name: shortcut.name, address: shortcut.address, lat: latitude, lng: longitude, ref: { shortcutId: shortcut.id } } };
}

export function findShortcut(id: string): Shortcut | undefined {
  return SHORTCUTS.find((s) => s.id === id);
}

/** Entrées du menu de l'accueil. `ready` : l'écran existe ; sinon « Bientôt disponible ». */
export const MENU_ITEMS = [
  { id: "mes-courses", label: "Mes courses", path: "/mes-courses", ready: false },
  { id: "lieux", label: "Lieux", path: "/lieux", ready: true },
  { id: "aide", label: "Aide", path: "/aide", ready: true },
  { id: "compte", label: "Compte", path: "/compte", ready: true },
] as const;
