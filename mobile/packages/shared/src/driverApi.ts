import { apiPost } from "./apiClient";
import { apiBaseUrlRaw } from "./config";
import { getFirebaseAuth } from "./firebase";
import { RIDE_ACTION_PATH, type RideAction } from "./rides";

// Écritures du chauffeur (lot M3) : TOUTES passent par une route de izymoto.com avec le jeton
// Firebase. L'appli n'écrit jamais dans Firestore ; le compte est déduit du jeton, jamais du corps.

async function freshIdToken(): Promise<string> {
  const user = getFirebaseAuth().currentUser;
  if (!user) throw new Error("Session expirée : reconnectez-vous.");
  return user.getIdToken();
}

// POST /api/driver/availability { availability } (lot M3a, D-021).
export async function setAvailability(value: "online" | "offline"): Promise<void> {
  await apiPost(apiBaseUrlRaw ?? "", "/api/driver/availability", await freshIdToken(), { availability: value });
}

// POST /api/rides/{accept|start|complete|release} { bookingId, reason? } (lot 2.1).
export async function runRideAction(action: RideAction, bookingId: string, reason?: string): Promise<void> {
  await apiPost(apiBaseUrlRaw ?? "", RIDE_ACTION_PATH[action], await freshIdToken(), {
    bookingId,
    ...(action === "release" ? { reason } : {}),
  });
}
