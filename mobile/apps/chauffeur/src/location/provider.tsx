import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, Linking } from "react-native";
import { useRouter } from "expo-router";
import * as Location from "expo-location";
import { isPermissionDenied, subscribeTrackedBookings } from "@izymoto/shared";
import { useSession } from "../session";
import { RideLocationController, type PermissionState, type SharingStatus } from "./controller";
import {
  isRideLocationRunning,
  onRideLocationQuality,
  onRideLocationStopped,
  setTrackedGuard,
  startRideLocation,
  stopRideLocation,
} from "./task";

// Branche le contrôleur de partage de position (lot M3b) sur la session, les courses du chauffeur (lecture
// temps réel de `bookings`) et le cycle de vie de l'appli. Le contrôleur décide ; le serveur et les règles
// Firestore restent seuls juges.

async function readPermission(): Promise<PermissionState> {
  const p = await Location.getForegroundPermissionsAsync();
  if (p.granted) return "granted";
  // Statut « refusé » mais la fenêtre système peut encore s'afficher (Android) : on peut redemander.
  return p.canAskAgain ? "undetermined" : "denied";
}

interface LocationShareValue {
  status: SharingStatus;
  // Relevés reçus mais trop imprécis (position approximative, signal faible) : rien n'est envoyé au client.
  imprecise: boolean;
  // Demande de permission faite depuis l'écran d'information : relance l'évaluation.
  permissionChanged: () => Promise<void>;
  // « Activer » : écran d'information si la fenêtre système peut s'afficher, sinon réglages du téléphone.
  enable: () => void;
  // Ouvre l'écran d'information (rendu par `LocationPrompter`).
  promptRequest: number;
}

const LocationShareContext = createContext<LocationShareValue | null>(null);

export function LocationShareProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const [status, setStatus] = useState<SharingStatus>({ kind: "idle" });
  const [promptRequest, setPromptRequest] = useState(0);
  const [impreciseRaw, setImprecise] = useState(false);
  const statusRef = useRef<SharingStatus>(status);
  statusRef.current = status;

  const controller = useMemo(
    () =>
      new RideLocationController({
        now: () => Date.now(),
        isForeground: () => AppState.currentState === "active",
        getPermission: readPermission,
        isRunning: isRideLocationRunning,
        start: startRideLocation,
        stop: stopRideLocation,
        setTimer: (fn, ms) => {
          const id = setTimeout(fn, ms);
          return () => clearTimeout(id);
        },
        onStatus: setStatus,
      }),
    []
  );

  // Un refus des règles n'arrête la tâche que si le contrôleur confirme que la course n'est plus suivie ;
  // la qualité des relevés (précision) sert au bandeau « Position imprécise ».
  useEffect(() => {
    setTrackedGuard((bookingId) => controller.isTracked(bookingId));
    const stop = onRideLocationQuality((quality) => setImprecise(quality === "imprecise"));
    return () => {
      setTrackedGuard(() => false);
      stop();
    };
  }, [controller]);

  // La tâche s'est arrêtée d'elle-même (refus des règles, permission retirée).
  useEffect(
    () =>
      onRideLocationStopped((bookingId, reason) => {
        void (reason === "denied" ? controller.notifyDenied(bookingId) : controller.notifyStopped(bookingId));
      }),
    [controller]
  );

  // Fiche non active, déconnexion, suppression du compte : arrêt. Compte actif : écoute de mes courses.
  const uid = session.status === "ready" && session.gate.kind === "active" ? session.user.uid : null;
  useEffect(() => {
    if (!uid) {
      void controller.stopNow();
      return;
    }
    const stop = subscribeTrackedBookings(
      uid,
      (rides) => void controller.setRides(uid, rides),
      (error) => {
        console.warn("Écoute des courses à suivre interrompue", error);
        // Lecture refusée (compte suspendu…) : plus aucun partage. Autre erreur (réseau) : l'état est conservé.
        if (isPermissionDenied(error)) void controller.setRides(uid, []);
      }
    );
    return () => {
      stop();
      void controller.stopNow();
    };
  }, [uid, controller]);

  // Retour au premier plan : reprise (appli rouverte pendant une course) et re-vérification de la fenêtre.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void controller.refresh();
    });
    return () => sub.remove();
  }, [controller]);

  const permissionChanged = useCallback(() => controller.refresh(), [controller]);
  const enable = useCallback(() => {
    const current = statusRef.current;
    // Refus définitif, ou position approximative : seuls les réglages du téléphone permettent de corriger.
    if ((current.kind === "needs-permission" && !current.canAsk) || current.kind === "sharing") {
      Linking.openSettings().catch(() => undefined);
      return;
    }
    setPromptRequest((n) => n + 1);
  }, []);

  const imprecise = impreciseRaw && status.kind === "sharing";
  const value = useMemo(
    () => ({ status, imprecise, permissionChanged, enable, promptRequest }),
    [status, imprecise, permissionChanged, enable, promptRequest]
  );
  return <LocationShareContext.Provider value={value}>{children}</LocationShareContext.Provider>;
}

export function useLocationShare(): LocationShareValue {
  const ctx = useContext(LocationShareContext);
  if (!ctx) throw new Error("useLocationShare doit être utilisé dans LocationShareProvider");
  return ctx;
}

// Ouvre l'écran d'information avant la fenêtre système : une fois par course et par lancement de l'appli
// quand la permission n'a jamais été demandée, puis à chaque appui sur « Activer ». Rendu dans la pile de navigation.
export function LocationPrompter() {
  const { status, promptRequest } = useLocationShare();
  const router = useRouter();
  const shownFor = useRef<string | null>(null);
  const lastRequest = useRef(0);

  useEffect(() => {
    if (status.kind !== "needs-permission" || !status.canAsk) return;
    if (shownFor.current === status.bookingId) return;
    shownFor.current = status.bookingId;
    router.push("/permission-position");
  }, [status, router]);

  useEffect(() => {
    if (promptRequest === lastRequest.current) return;
    lastRequest.current = promptRequest;
    router.push("/permission-position");
  }, [promptRequest, router]);

  return null;
}
