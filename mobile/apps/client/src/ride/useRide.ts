import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import * as Notifications from "expo-notifications";
import { clientApi } from "../api/instance";
import { ClientApiError, describeApiError } from "../api/errors";
import { createPoller } from "./poller";
import { isTerminal, mergeRide, type RideView } from "./ride";

export interface UseRide {
  view: RideView | null;
  /** Message d'erreur (réseau, course introuvable) ; la dernière lecture reste affichée si elle existe. */
  error: string | null;
  /** Course introuvable ou plus accessible (404, session) : inutile de réessayer. */
  fatal: boolean;
  loading: boolean;
  refresh: () => void;
}

// Suivi de la course : sondage 5 s tant que l'écran est affiché ET l'appli au premier plan (contrat §6, repli par
// sondage). Arrêt à la perte du focus, en arrière-plan et dès que la course est terminée ou annulée. Une
// notification reçue pour cette course déclenche une lecture immédiate. Aucune position n'est conservée au-delà de
// la dernière lecture en mémoire.
export function useRide(id: string): UseRide {
  const [view, setView] = useState<RideView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fatal, setFatal] = useState(false);
  const [loading, setLoading] = useState(true);
  const pollerRef = useRef<ReturnType<typeof createPoller<RideView>> | null>(null);
  const focused = useRef(false);

  useEffect(() => {
    setView(null);
    setError(null);
    setFatal(false);
    setLoading(true);
    const poller = createPoller<RideView>({
      fetch: () => clientApi.ride(id),
      onData: (next) => {
        setView((prev) => mergeRide(prev, next));
        setError(null);
        setLoading(false);
      },
      onError: (e, isFatal) => {
        setError(isFatal && e instanceof ClientApiError && e.code === "invalid_response" ? "Statut indisponible. Mettez l'appli à jour ou contactez le support." : describeApiError(e));
        setFatal(isFatal);
        setLoading(false);
      },
      isDone: (v) => isTerminal(v.status),
    });
    pollerRef.current = poller;
    if (focused.current && AppState.currentState === "active") poller.start();

    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active" && focused.current) poller.start();
      else poller.stop();
    });
    const received = Notifications.addNotificationReceivedListener((n) => {
      const data = n.request.content.data as { bookingId?: unknown } | undefined;
      if (data?.bookingId === id) poller.refreshNow();
    });
    return () => {
      poller.stop();
      pollerRef.current = null;
      appState.remove();
      received.remove();
    };
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (AppState.currentState === "active") pollerRef.current?.start();
      return () => {
        focused.current = false;
        pollerRef.current?.stop();
      };
    }, [])
  );

  const refresh = useCallback(() => {
    setFatal(false);
    const poller = pollerRef.current;
    if (!poller) return;
    if (poller.isRunning()) poller.refreshNow();
    else if (focused.current) poller.start();
  }, []);

  return { view, error, fatal, loading, refresh };
}
