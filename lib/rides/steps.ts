// Étape d'une course en cours (lot M3d), déduite des dates écrites par le serveur : le statut
// reste `assigned` pendant « en route » et « arrivé » (pas de nouveau statut, D-023).
// Fonctions pures, utilisables côté navigateur comme côté serveur.

export type RideStep = "accepted" | "en_route" | "arrived" | "in_progress";

interface StepInput {
  status?: string | null;
  driverEnRouteAt?: unknown;
  driverArrivedAt?: unknown;
}

// null : la course n'est ni assignée ni en cours (aucune étape à afficher).
export function rideStep(b: StepInput | null | undefined): RideStep | null {
  if (!b) return null;
  if (b.status === "in_progress") return "in_progress";
  if (b.status !== "assigned") return null;
  if (b.driverArrivedAt) return "arrived";
  if (b.driverEnRouteAt) return "en_route";
  return "accepted";
}

const LABELS: Record<RideStep, string> = {
  accepted: "Acceptée",
  en_route: "Chauffeur en route",
  arrived: "Chauffeur arrivé",
  in_progress: "En course",
};

export function rideStepLabel(b: StepInput | null | undefined): string | null {
  const step = rideStep(b);
  return step ? LABELS[step] : null;
}

// Heure à partir de laquelle le suivi démarre (null : déjà ouvert ou inconnue).
export function trackingOpensAtMs(b: { trackingOpensAt?: unknown } | null | undefined): number | null {
  const v = b?.trackingOpensAt as { toMillis?: () => number } | null | undefined;
  return v && typeof v.toMillis === "function" ? v.toMillis() : null;
}
