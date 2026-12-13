import { useCallback, useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Unsubscribe } from "firebase/firestore";
import {
  filterHidden,
  hideRide,
  isMyActiveRide,
  listenErrorMessage,
  mergeDriverRides,
  parseHidden,
  purgeHidden,
  subscribeActiveRides,
  subscribeBooking,
  subscribeDriverDocuments,
  subscribeDriverPayoutAccount,
  subscribeHistoryRides,
  subscribePool,
  subscribePoolRide,
  type ActiveRide,
  type DriverDocuments,
  type HiddenRides,
  type HistoryRide,
  type PayoutAccount,
  type PoolRide,
  type RideLookup,
} from "@izymoto/shared";
import { HIDDEN_RIDES_KEY } from "./constants";


export interface ListState<T> {
  items: T[];
  loading: boolean;
  error: string | null;
}

// Offres du pool en temps réel. L'écoute n'existe que si `enabled` (chauffeur actif ET en service).
// `stop()` coupe l'écoute immédiatement : à appeler AVANT de passer hors service, pour que le
// serveur ne refuse pas une écoute encore ouverte.
export function usePool(enabled: boolean) {
  const [state, setState] = useState<ListState<PoolRide>>({ items: [], loading: false, error: null });
  const unsubscribe = useRef<Unsubscribe | null>(null);

  const stop = useCallback(() => {
    unsubscribe.current?.();
    unsubscribe.current = null;
  }, []);

  useEffect(() => {
    if (!enabled) {
      stop();
      setState({ items: [], loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    unsubscribe.current = subscribePool(
      (items) => setState({ items, loading: false, error: null }),
      (error) => {
        // Refus (hors service, compte non validé) ou panne : message lisible, écoute terminée.
        stop();
        setState({ items: [], loading: false, error: listenErrorMessage(error).message });
      }
    );
    return stop;
  }, [enabled, stop]);

  return { ...state, stop };
}

// Documents déposés, en temps réel (lot M3c). L'écoute n'existe que si `enabled` (écran ouvert, compte actif ou en
// attente) et s'arrête à la fermeture de l'écran.
export function useDriverDocuments(uid: string, enabled: boolean) {
  const [state, setState] = useState<{ documents: DriverDocuments; loading: boolean; error: string | null }>({ documents: {}, loading: enabled, error: null });

  useEffect(() => {
    if (!enabled) {
      setState({ documents: {}, loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    return subscribeDriverDocuments(
      uid,
      (documents) => setState({ documents, loading: false, error: null }),
      () => setState({ documents: {}, loading: false, error: "Impossible de charger vos documents pour le moment. Vérifiez votre connexion." })
    );
  }, [uid, enabled]);

  return state;
}

// Historique seul (lot M3e) : `driverRides/{uid}/rides`, sans ouvrir la lecture des réservations complètes
// de `bookings`. Écoute ouverte seulement sur l'écran « Mes gains ». LECTURE SEULE.
export function useHistoryRides(uid: string) {
  const [state, setState] = useState<{ rides: HistoryRide[]; loading: boolean; error: string | null }>({ rides: [], loading: true, error: null });

  useEffect(() => {
    setState({ rides: [], loading: true, error: null });
    return subscribeHistoryRides(
      uid,
      (rides) => setState({ rides, loading: false, error: null }),
      (error) =>
        setState((s) => ({
          ...s,
          loading: false,
          error: listenErrorMessage(error).kind === "denied" ? "Vos gains ne sont pas accessibles pour le moment." : listenErrorMessage(error).message,
        }))
    );
  }, [uid]);

  return state;
}

// Compte de versement (lot M3e) : seul l'IBAN masqué arrive ici (`{ ibanMasked }`), jamais l'IBAN complet.
export function useDriverPayoutAccount(uid: string) {
  const [state, setState] = useState<{ account: PayoutAccount | null; loading: boolean; error: boolean }>({ account: null, loading: true, error: false });

  useEffect(() => {
    setState({ account: null, loading: true, error: false });
    return subscribeDriverPayoutAccount(
      uid,
      (account) => setState({ account, loading: false, error: false }),
      () => setState({ account: null, loading: false, error: true })
    );
  }, [uid]);

  return state;
}

// Offres masquées sur cet appareil (par compte). Purge : seules les offres encore dans le pool restent.
export function useHiddenRides(uid: string) {
  const [hidden, setHidden] = useState<HiddenRides>({});
  const [loaded, setLoaded] = useState(false);
  const key = HIDDEN_RIDES_KEY + uid;

  useEffect(() => {
    let cancelled = false;
    void AsyncStorage.getItem(key)
      .catch(() => null)
      .then((raw) => {
        if (cancelled) return;
        setHidden(parseHidden(raw));
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const save = useCallback(
    (next: HiddenRides) => {
      setHidden(next);
      void AsyncStorage.setItem(key, JSON.stringify(next)).catch(() => undefined);
    },
    [key]
  );

  // Sans lecture préalable du stockage, masquer écraserait les masquages déjà enregistrés : ignoré.
  const hide = useCallback((bookingId: string) => {
    if (loaded) save(hideRide(hidden, bookingId));
  }, [hidden, loaded, save]);

  // À appeler avec la liste complète du pool (jamais pendant un chargement ni après une erreur).
  const purge = useCallback(
    (poolIds: string[]) => {
      if (!loaded) return;
      const next = purgeHidden(hidden, poolIds);
      if (Object.keys(next).length !== Object.keys(hidden).length) save(next);
    },
    [hidden, loaded, save]
  );

  const visible = useCallback(<T extends { id: string }>(rides: T[]) => filterHidden(rides, hidden), [hidden]);
  return { hidden, loaded, hide, purge, visible };
}

// Mes courses : en cours / à venir (réservation complète) et historique, fusionnés comme sur le site.
export function useMyRides(uid: string) {
  const [active, setActive] = useState<ActiveRide[]>([]);
  const [history, setHistory] = useState<HistoryRide[]>([]);
  const [loading, setLoading] = useState({ active: true, history: true });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading({ active: true, history: true });
    setError(null);
    const fail = (error: unknown) => {
      setError(listenErrorMessage(error).kind === "denied" ? "Vos courses ne sont pas accessibles pour le moment." : listenErrorMessage(error).message);
      setLoading({ active: false, history: false });
    };
    const stopActive = subscribeActiveRides(
      uid,
      (rides) => {
        setActive(rides);
        setLoading((l) => ({ ...l, active: false }));
      },
      fail
    );
    const stopHistory = subscribeHistoryRides(
      uid,
      (rides) => {
        setHistory(rides);
        setLoading((l) => ({ ...l, history: false }));
      },
      fail
    );
    return () => {
      stopActive();
      stopHistory();
    };
  }, [uid]);

  return { ...mergeDriverRides(active, history), loading: loading.active || loading.history, error };
}

export type DetailState = { status: "loading" } | ({ status: "ready" } & RideLookup) | { status: "denied" };

// Détail d'une course : `bookings/{id}` si elle est à moi et en cours, sinon `ridePool/{id}`, sinon
// « plus disponible ». `reload` relance les deux lectures (après une action : les droits de lecture
// changent, et Firestore ferme une écoute refusée).
export function useRideDetail(bookingId: string, uid: string) {
  const [booking, setBooking] = useState<{ done: boolean; ride: ActiveRide | null }>({ done: false, ride: null });
  const [pool, setPool] = useState<{ done: boolean; ride: PoolRide | null; denied: boolean }>({ done: false, ride: null, denied: false });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    setBooking({ done: false, ride: null });
    setPool({ done: false, ride: null, denied: false });
    const stopBooking = subscribeBooking(
      bookingId,
      // Seule ma course en cours (driverId = moi, assigned / in_progress) ouvre le mode « course en cours ».
      (ride) => setBooking({ done: true, ride: isMyActiveRide(ride, uid) ? ride : null }),
      // Course d'un autre ou terminée : pas lisible dans `bookings`, c'est normal.
      () => setBooking({ done: true, ride: null })
    );
    const stopPool = subscribePoolRide(
      bookingId,
      (ride) => setPool({ done: true, ride, denied: false }),
      (error) => setPool({ done: true, ride: null, denied: listenErrorMessage(error).kind === "denied" })
    );
    return () => {
      stopBooking();
      stopPool();
    };
  }, [bookingId, uid, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  let state: DetailState;
  if (!booking.done || !pool.done) {
    // Une course à moi s'affiche dès que sa réservation est lue, sans attendre le pool.
    state = booking.ride ? { status: "ready", kind: "active", ride: booking.ride } : { status: "loading" };
  } else if (booking.ride) state = { status: "ready", kind: "active", ride: booking.ride };
  else if (pool.ride) state = { status: "ready", kind: "pool", ride: pool.ride };
  else if (pool.denied) state = { status: "denied" };
  else state = { status: "ready", kind: "gone" };
  return { state, reload };
}
