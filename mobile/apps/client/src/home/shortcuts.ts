// Raccourcis de l'accueil (M4c-0, D-027). Coordonnées fixes des aéroports et gares : repères d'affichage et de
// pré-remplissage seulement. Le prix, l'itinéraire et la validité d'un trajet sont toujours calculés par le
// serveur (lots suivants) ; aucune logique tarifaire ici.

export type Coordinates = { latitude: number; longitude: number };

export type ShortcutId = "home" | "work" | "cdg" | "orly" | "gare-du-nord" | "gare-de-lyon";

export type Shortcut =
  | { id: "home" | "work"; label: string; kind: "saved" }
  | { id: Exclude<ShortcutId, "home" | "work">; label: string; kind: "place"; name: string; coordinates: Coordinates };

/** Centre de Paris : carte de repli quand la position n'est pas connue. */
export const PARIS_CENTER: Coordinates = { latitude: 48.8566, longitude: 2.3522 };

export const AIRPORTS_AND_STATIONS = {
  cdg: { name: "Aéroport Paris-Charles de Gaulle", coordinates: { latitude: 49.0097, longitude: 2.5479 } },
  orly: { name: "Aéroport Paris-Orly", coordinates: { latitude: 48.7262, longitude: 2.3652 } },
  "gare-du-nord": { name: "Gare du Nord", coordinates: { latitude: 48.8809, longitude: 2.3553 } },
  "gare-de-lyon": { name: "Gare de Lyon", coordinates: { latitude: 48.8443, longitude: 2.3744 } },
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
 * Suite donnée au toucher d'une puce. Domicile / Travail dépendent des lieux enregistrés (lot suivant) : tant
 * qu'ils n'existent pas, « Bientôt disponible ». Un lieu fixe ouvre la recherche avec la destination remplie.
 */
export type ShortcutAction =
  | { type: "coming-soon"; label: string }
  | { type: "search"; destination: { name: string; coordinates: Coordinates } };

export function shortcutAction(shortcut: Shortcut): ShortcutAction {
  if (shortcut.kind === "saved") return { type: "coming-soon", label: shortcut.label };
  return { type: "search", destination: { name: shortcut.name, coordinates: shortcut.coordinates } };
}

export function findShortcut(id: string): Shortcut | undefined {
  return SHORTCUTS.find((s) => s.id === id);
}

/** Entrées du menu de l'accueil. `ready` : l'écran existe ; sinon « Bientôt disponible ». */
export const MENU_ITEMS = [
  { id: "mes-courses", label: "Mes courses", path: "/mes-courses", ready: false },
  { id: "lieux", label: "Lieux", path: "/lieux", ready: false },
  { id: "aide", label: "Aide", path: "/aide", ready: true },
  { id: "compte", label: "Compte", path: "/compte", ready: true },
] as const;
