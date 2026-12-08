import { doc, getDoc } from "firebase/firestore";
import { resolveDriverGate, type DriverGate } from "./driverGate";
import { getFirebaseDb } from "./firebase";

// Lecture seule de `users/{uid}` et `drivers/{uid}` (règles : lecture de son propre profil).
// L'appli n'écrit jamais dans ces collections.
export async function loadDriverGate(uid: string): Promise<DriverGate> {
  const db = getFirebaseDb();
  const [userSnap, driverSnap] = await Promise.all([getDoc(doc(db, "users", uid)), getDoc(doc(db, "drivers", uid))]);
  return resolveDriverGate(userSnap.data()?.role, driverSnap.data()?.status);
}
