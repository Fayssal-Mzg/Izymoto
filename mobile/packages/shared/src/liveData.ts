import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  where,
  type Unsubscribe,
} from "firebase/firestore";
import { getFirebaseDb } from "./firebase";
import {
  hydrateActiveRide,
  hydrateHistoryRide,
  hydratePoolRide,
  type ActiveRide,
  type HistoryRide,
  type PoolRide,
} from "./rides";
import { hydrateTrackedBooking, type TrackedBooking } from "./location";
import { hydrateDriverDocuments, type DriverDocuments } from "./documents";
import { hydratePayoutAccount, type PayoutAccount } from "./earnings";

// Écoutes temps réel (lot M3), en LECTURE SEULE ; les règles Firestore décident de ce qui est
// lisible. Chaque fonction renvoie la fonction d'arrêt de l'écoute. Les erreurs sont transmises
// brutes à l'appelant, qui les convertit en message (`listenErrorMessage`) : jamais affichées telles quelles.

export interface DriverLive {
  status: string | null;
  availability: "online" | "offline";
}

// Documents déposés (lot M3c) : même fiche `drivers/{uid}` que `subscribeDriver`, mais seule la liste des
// documents est lue ; ouverte seulement sur l'écran « Mes documents ». Le chemin Storage n'en sort jamais.
export function subscribeDriverDocuments(uid: string, onData: (documents: DriverDocuments) => void, onError: (e: unknown) => void): Unsubscribe {
  return onSnapshot(
    doc(getFirebaseDb(), "drivers", uid),
    (snap) => onData(hydrateDriverDocuments(snap.data()?.documents)),
    onError
  );
}

// Compte de versement (lot M3e) : même fiche `drivers/{uid}`, mais seul l'IBAN MASQUÉ en sort (`{ ibanMasked }`).
// L'IBAN complet reste dans cette fonction : ni état, ni journal, ni erreur. Ouverte seulement sur l'écran
// « Mes gains ». LECTURE SEULE.
export function subscribeDriverPayoutAccount(uid: string, onData: (account: PayoutAccount) => void, onError: (e: unknown) => void): Unsubscribe {
  return onSnapshot(
    doc(getFirebaseDb(), "drivers", uid),
    (snap) => onData(hydratePayoutAccount(snap.data())),
    // Seul le code d'erreur est transmis : jamais l'objet du SDK.
    (error) => onError({ code: typeof error?.code === "string" ? error.code : "unknown" })
  );
}

// Fiche `drivers/{uid}` : suspension, refus ou changement de disponibilité vus en quelques secondes.
// `null` si la fiche n'existe pas (ou plus).
export function subscribeDriver(uid: string, onData: (driver: DriverLive | null) => void, onError: (e: unknown) => void): Unsubscribe {
  return onSnapshot(
    doc(getFirebaseDb(), "drivers", uid),
    (snap) => {
      const d = snap.data();
      onData(
        snap.exists() && d
          ? { status: typeof d.status === "string" ? d.status : null, availability: d.availability === "online" ? "online" : "offline" }
          : null
      );
    },
    onError
  );
}

// Pool : même requête que le site (`ridePool`, createdAt décroissant). À n'ouvrir que pour un
// chauffeur actif ET en service (règle `isOnlineValidatedDriver`).
export function subscribePool(onData: (rides: PoolRide[]) => void, onError: (e: unknown) => void): Unsubscribe {
  return onSnapshot(
    query(collection(getFirebaseDb(), "ridePool"), orderBy("createdAt", "desc")),
    (snap) => onData(snap.docs.map((d) => hydratePoolRide(d.id, d.data()))),
    onError
  );
}

// Courses en cours du chauffeur (réservation complète : adresse, téléphone), statuts assigned / in_progress.
export function subscribeActiveRides(uid: string, onData: (rides: ActiveRide[]) => void, onError: (e: unknown) => void): Unsubscribe {
  return onSnapshot(
    query(
      collection(getFirebaseDb(), "bookings"),
      where("driverId", "==", uid),
      where("status", "in", ["assigned", "in_progress"]),
      orderBy("createdAt", "desc")
    ),
    (snap) => onData(snap.docs.map((d) => hydrateActiveRide(d.id, d.data()))),
    onError
  );
}

// Courses à suivre pour le partage de position (lot M3b) : même requête que `subscribeActiveRides`, mais
// seuls statut, chauffeur, `trackingOpensAt` et `reservationDate` sont lus. LECTURE SEULE.
export function subscribeTrackedBookings(uid: string, onData: (rides: TrackedBooking[]) => void, onError: (e: unknown) => void): Unsubscribe {
  return onSnapshot(
    query(
      collection(getFirebaseDb(), "bookings"),
      where("driverId", "==", uid),
      where("status", "in", ["assigned", "in_progress"]),
      orderBy("createdAt", "desc")
    ),
    (snap) => onData(snap.docs.map((d) => hydrateTrackedBooking(d.id, d.data()))),
    onError
  );
}

// Historique réduit (`driverRides/{uid}/rides`) : zones, date, statut, part chauffeur.
export function subscribeHistoryRides(uid: string, onData: (rides: HistoryRide[]) => void, onError: (e: unknown) => void): Unsubscribe {
  return onSnapshot(
    query(collection(getFirebaseDb(), "driverRides", uid, "rides"), orderBy("createdAt", "desc")),
    (snap) => onData(snap.docs.map((d) => hydrateHistoryRide(d.id, d.data()))),
    onError
  );
}

// Détail : `bookings/{id}` (lisible seulement si la course est à moi et en cours) et `ridePool/{id}`.
// Un refus de lecture sur l'un des deux est normal (course d'un autre, ou hors service) : l'appelant
// reçoit `null` pour la source concernée et décide du message.
export function subscribeBooking(
  bookingId: string,
  onData: (ride: ActiveRide | null) => void,
  onDenied: () => void
): Unsubscribe {
  return onSnapshot(
    doc(getFirebaseDb(), "bookings", bookingId),
    (snap) => onData(snap.exists() ? hydrateActiveRide(snap.id, snap.data()) : null),
    () => onDenied()
  );
}

export function subscribePoolRide(
  bookingId: string,
  onData: (ride: PoolRide | null) => void,
  onError: (e: unknown) => void
): Unsubscribe {
  return onSnapshot(
    doc(getFirebaseDb(), "ridePool", bookingId),
    (snap) => onData(snap.exists() ? hydratePoolRide(snap.id, snap.data()) : null),
    onError
  );
}
