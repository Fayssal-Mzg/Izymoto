// Charte de l'appli Client (M4c-0, D-027) : vert foncé et turquoise Izymoto, fond clair, peu de texte,
// grandes zones de toucher. Constantes seulement (aucune logique métier).

export const colors = {
  /** Vert foncé Izymoto : titres, bouton principal. */
  navy: "#0E2620",
  /** Turquoise Izymoto : accents, marqueur, repères. */
  mint: "#68D1BF",
  /** Fond clair. */
  cream: "#F4F8F7",
  text: "#13251F",
  muted: "#5C6F69",
  danger: "#B3261E",
  border: "#D5E2DE",
  white: "#FFFFFF",
  /** Turquoise très clair : puces, fonds de sélection. */
  mintSoft: "#E3F6F2",
  /** Fond neutre de la carte quand elle n'est pas disponible. */
  mapFallback: "#E6EEEC",
} as const;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;

export const radius = { sm: 10, md: 14, lg: 20, pill: 999 } as const;

export const typography = {
  title: { fontSize: 26, fontWeight: "700" },
  heading: { fontSize: 18, fontWeight: "700" },
  body: { fontSize: 16, lineHeight: 23 },
  small: { fontSize: 14, lineHeight: 20 },
  button: { fontSize: 18, fontWeight: "700" },
} as const;

/** Hauteur minimale d'une zone tactile (accessibilité). */
export const TOUCH_MIN = 48;
/** Hauteur du gros bouton principal. */
export const BIG_BUTTON_HEIGHT = 58;
