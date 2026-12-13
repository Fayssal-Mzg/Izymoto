// Détection de l'annulation d'une course déjà attribuée (lot M3f). Fonction pure, sans
// accès Firestore : elle compare l'état d'une course avant et après une écriture.

interface BookingLike {
  status?: unknown;
  driverId?: unknown;
}

const ASSIGNED_STATES = new Set(["assigned", "in_progress"]);

// Renvoie l'uid du chauffeur à prévenir si la course lui était attribuée (assigned ou
// in_progress) et qu'elle est annulée ou supprimée ; sinon null.
export function driverCancellationOf(before: BookingLike | null | undefined, after: BookingLike | null | undefined): string | null {
  if (!before) return null;
  const driverUid = before.driverId;
  if (typeof driverUid !== "string" || !driverUid) return null;
  if (typeof before.status !== "string" || !ASSIGNED_STATES.has(before.status)) return null;
  if (after && after.status !== "cancelled") return null;
  return driverUid;
}
