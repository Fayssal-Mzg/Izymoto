// Situation d'un compte dans l'appli Chauffeur (fonction pure, D-018). Le serveur décide du
// rôle et du statut ; l'appli les lit seulement.
export type DriverGate =
  | { kind: "active" }
  | { kind: "pending" }
  | { kind: "blocked"; status: string }
  | { kind: "not-driver" };

// Rôle de `users/{uid}` et statut de `drivers/{uid}` (undefined si la fiche n'existe pas).
export function resolveDriverGate(role: unknown, driverStatus: unknown): DriverGate {
  if (role !== "driver" || typeof driverStatus !== "string") return { kind: "not-driver" };
  if (driverStatus === "active") return { kind: "active" };
  if (driverStatus === "pending") return { kind: "pending" };
  return { kind: "blocked", status: driverStatus };
}
