// Panneau de l'accueil, dépliable vers le bas : issue d'un geste sur la poignée (dy > 0 : vers le bas).
export const PANEL_SWIPE_PX = 24;

export type PanelOutcome = "expand" | "collapse" | "toggle" | "none";

export function panelOutcome(dy: number, expanded: boolean): PanelOutcome {
  if (dy > PANEL_SWIPE_PX) return expanded ? "none" : "expand";
  if (dy < -PANEL_SWIPE_PX) return expanded ? "collapse" : "none";
  return Math.abs(dy) <= 6 ? "toggle" : "none";
}
