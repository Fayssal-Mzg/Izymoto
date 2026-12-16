// Disponibilité de la carte (M4c-0). Android = Google Maps, qui exige une clé fournie au build
// (GOOGLE_MAPS_ANDROID_API_KEY, variable EAS lue par app.config.ts) ; iOS = Apple Maps, sans clé.
// Clé absente : fond neutre à la place de la carte, sans plantage. La clé elle-même n'est jamais lue ici.

export type MapMode = "native" | "unavailable";

export function mapMode({ os, androidKeyConfigured }: { os: string; androidKeyConfigured: boolean }): MapMode {
  if (os === "android") return androidKeyConfigured ? "native" : "unavailable";
  return os === "ios" ? "native" : "unavailable";
}

export const MAP_UNAVAILABLE_TEXT = "Carte indisponible pour le moment. Vous pouvez quand même saisir votre trajet.";
