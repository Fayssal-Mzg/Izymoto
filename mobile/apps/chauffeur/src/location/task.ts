import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { getFirebaseAuth, getFirebaseDb } from "@izymoto/shared";
import { LocationWriter, isLocationLocked, type Quality } from "./writer";

// Tâche de position (lot M3b, D-023). À importer en TÊTE de app/_layout.tsx : `defineTask` doit être exécuté au
// niveau du module, avant tout rendu, y compris quand le système relance le JavaScript pour livrer une position.
//
// SEULE écriture Firestore de l'appli (écart assumé à D-020, voir docs/plans/2026-12-12-lot-M3b-position.md § 1) :
// `rideLocations/{bookingId}`, un document par course, écrasé, sans historique. Les règles imposent le chauffeur
// assigné et validé, une course `assigned` / `in_progress`, la liste de champs et leurs bornes, `ts` posé par
// le serveur et une écriture toutes les 2 s au plus. L'appli n'efface JAMAIS ce document (le serveur s'en charge).

export const RIDE_LOCATION_TASK = "izymoto-ride-location";

// Une position est livrée toutes les ~4 s ; `shouldSend` décide ensuite si elle part.
const UPDATE_OPTIONS: Location.LocationTaskOptions = {
  accuracy: Location.Accuracy.High,
  timeInterval: 4_000,
  distanceInterval: 10,
  activityType: Location.ActivityType.OtherNavigation,
  pausesUpdatesAutomatically: false,
  // iOS : barre bleue visible tant que la position est partagée.
  showsBackgroundLocationIndicator: true,
  // Android : service de premier plan, notification permanente, arrêté si l'appli est fermée.
  foregroundService: {
    notificationTitle: "Course en cours : position partagée",
    notificationBody: "Le client de la course suit votre position. Arrêt automatique à la fin de la course.",
    killServiceOnDestroy: true,
  },
};

export type StopReason = "denied" | "stopped";
type StopListener = (bookingId: string, reason: StopReason) => void;
const stopListeners = new Set<StopListener>();
const qualityListeners = new Set<(quality: Quality) => void>();
// Le contrôleur est prévenu quand la tâche s'arrête d'elle-même, et de la qualité des relevés.
export function onRideLocationStopped(listener: StopListener): () => void {
  stopListeners.add(listener);
  return () => stopListeners.delete(listener);
}
export function onRideLocationQuality(listener: (quality: Quality) => void): () => void {
  qualityListeners.add(listener);
  return () => qualityListeners.delete(listener);
}

// Le contrôleur dit si une course est encore suivie : un refus des règles n'arrête le partage que s'il le confirme.
let trackedGuard: (bookingId: string) => boolean = () => false;
export function setTrackedGuard(guard: (bookingId: string) => boolean) {
  trackedGuard = guard;
}

function emitStopped(bookingId: string, reason: StopReason) {
  for (const listener of stopListeners) listener(bookingId, reason);
}

// Contexte du partage dans l'écrivain. Absent (JavaScript relancé seul par le système) : la tâche s'arrête, elle
// ne devine jamais une course : l'appli reprend le partage à la prochaine ouverture.
const writer = new LocationWriter({
  write: (bookingId, fix) => setDoc(doc(getFirebaseDb(), "rideLocations", bookingId), { ...fix, ts: serverTimestamp() }),
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  },
  isTracked: (bookingId) => trackedGuard(bookingId),
  onDenied: async (bookingId) => {
    await stopRideLocation();
    emitStopped(bookingId, "denied");
  },
  onQuality: (quality) => {
    for (const listener of qualityListeners) listener(quality);
  },
});

export async function startRideLocation(target: { bookingId: string; uid: string }): Promise<void> {
  // Déconnexion ou suppression du compte en cours : aucun redémarrage.
  if (isLocationLocked()) throw new Error("Partage de position verrouillé (déconnexion en cours)");
  writer.setContext(target);
  try {
    await Location.startLocationUpdatesAsync(RIDE_LOCATION_TASK, UPDATE_OPTIONS);
  } catch (error) {
    writer.setContext(null);
    throw error;
  }
}

// Arrête le partage. Le contexte est effacé AVANT l'arrêt natif : si celui-ci échoue, la prochaine position
// reçue par la tâche la fait s'arrêter (aucune écriture sans contexte).
export async function stopRideLocation(): Promise<void> {
  writer.setContext(null);
  try {
    if (await Location.hasStartedLocationUpdatesAsync(RIDE_LOCATION_TASK)) {
      await Location.stopLocationUpdatesAsync(RIDE_LOCATION_TASK);
    }
  } catch (error) {
    console.warn("Position : arrêt du service impossible", error);
  }
}

export async function isRideLocationRunning(): Promise<boolean> {
  try {
    return writer.context !== null && (await Location.hasStartedLocationUpdatesAsync(RIDE_LOCATION_TASK));
  } catch {
    return false;
  }
}

interface LocationTaskData {
  locations?: Location.LocationObject[];
}

TaskManager.defineTask<LocationTaskData>(RIDE_LOCATION_TASK, async ({ data, error }) => {
  const ctx = writer.context;
  if (!ctx) {
    await stopRideLocation();
    return;
  }
  if (error) {
    // Erreur du système (permission retirée, position indisponible) : on s'arrête seulement si la permission a disparu.
    try {
      const permission = await Location.getForegroundPermissionsAsync();
      if (!permission.granted) {
        await stopRideLocation();
        emitStopped(ctx.bookingId, "stopped");
      }
    } catch {
      // ignoré : la prochaine livraison réessaie
    }
    return;
  }

  const uid = getFirebaseAuth().currentUser?.uid;
  if (!uid || uid !== ctx.uid) {
    await stopRideLocation();
    emitStopped(ctx.bookingId, "stopped");
    return;
  }

  // Dernier relevé du lot reçu ; cadence, une écriture en vol et refus : voir `LocationWriter`.
  const fixes = data?.locations ?? [];
  const latest = fixes.reduce<Location.LocationObject | null>((a, b) => (a && a.timestamp >= b.timestamp ? a : b), null);
  if (!latest) return;
  await writer.handle({
    latitude: latest.coords.latitude,
    longitude: latest.coords.longitude,
    heading: latest.coords.heading,
    speed: latest.coords.speed,
    accuracy: latest.coords.accuracy,
    timestamp: latest.timestamp,
  });
});
