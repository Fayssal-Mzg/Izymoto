// Autorisation de position de l'appli Client (M4c-0). Position au premier plan seulement, jamais en arrière-plan.
// Fonctions pures : l'état système est lu par l'écran, qui applique la décision.

export type LocationPermissionState = {
  /** Permission accordée par l'utilisateur. */
  granted: boolean;
  /** Le système peut encore afficher sa fenêtre (faux après un refus définitif). */
  canAskAgain: boolean;
};

export type LocationStep =
  /** Position disponible. */
  | "ready"
  /** Écran d'explication à montrer avant la fenêtre système. */
  | "explain"
  /** Refus définitif : saisie manuelle, réglages du téléphone pour changer d'avis. */
  | "manual";

export function nextLocationStep(state: LocationPermissionState): LocationStep {
  if (state.granted) return "ready";
  return state.canAskAgain ? "explain" : "manual";
}

export const LOCATION_EXPLANATION = {
  title: "Pour vous localiser au départ",
  body: "Izymoto utilise votre position quand l'application est ouverte, pour centrer la carte et pré-remplir votre point de départ. Elle n'est pas suivie en arrière-plan.",
  note: "Vous pouvez refuser : vous saisirez alors votre départ à la main.",
  accept: "Continuer",
  later: "Saisir mon départ",
} as const;

/** Texte d'autorisation système (iOS et Android), identique dans app.config.ts. */
export const LOCATION_PERMISSION_TEXT = "Izymoto utilise votre position pour vous localiser au départ de votre course.";

/** Message affiché à l'accueil quand la position n'est pas disponible. */
export function manualEntryMessage(step: LocationStep): string | null {
  return step === "ready" ? null : "Position désactivée : saisissez votre départ.";
}
