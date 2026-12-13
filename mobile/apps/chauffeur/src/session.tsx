import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  clearPushVerification,
  getFirebaseAuth,
  loadDriverGate,
  resolveDriverGate,
  setNotificationsVisible,
  subscribeDriver,
  signOutEverywhere,
  unregisterFromPush,
  type DriverGate,
} from "@izymoto/shared";
import { HIDDEN_RIDES_KEY, PUSH_INTRO_KEY } from "./constants";
import { stopRideLocation } from "./location/task";
import { setLocationLocked } from "./location/writer";
import { cancelAllReminders } from "./reminders";

// Données locales d'un compte (offres masquées, écran d'explication des notifications) : effacées à la
// déconnexion et à la suppression du compte, pour qu'elles ne survivent pas sur un téléphone partagé.
async function clearLocalUserData(uid: string | undefined): Promise<void> {
  if (!uid) return;
  await AsyncStorage.multiRemove([HIDDEN_RIDES_KEY + uid, PUSH_INTRO_KEY + uid]).catch(() => undefined);
}

// Session de l'appli : utilisateur Firebase + situation chauffeur (lue, jamais écrite).

export type Session =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "error"; user: User; message: string }
  // `availability` : disponibilité lue en temps réel sur drivers/{uid} (écrite par le serveur seulement).
  | { status: "ready"; user: User; gate: DriverGate; availability: "online" | "offline" };

interface SessionContextValue {
  session: Session;
  refresh: () => Promise<void>;
  // Déconnexion : désinscrit d'abord les notifications. Renvoie "push-failed" si le serveur
  // n'a pas pu être joint (l'écran propose alors de réessayer ou de forcer).
  signOut: (force?: boolean) => Promise<"ok" | "push-failed">;
  // Après suppression du compte côté serveur : ferme la session locale sans appeler le serveur.
  closeLocalSession: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ status: "loading" });
  const generation = useRef(0);
  const lastUid = useRef<string | null>(null);

  const resolve = useCallback(async (user: User | null) => {
    const current = ++generation.current;
    // Changement d'utilisateur (ou déconnexion) : plus aucune vérification d'appareil n'est attendue.
    if ((user?.uid ?? null) !== lastUid.current) clearPushVerification();
    lastUid.current = user?.uid ?? null;
    // Nouvelle session : le verrou posé à la déconnexion est levé.
    if (user) setLocationLocked(false);
    setNotificationsVisible(user !== null);
    if (!user) {
      setSession({ status: "signedOut" });
      return;
    }
    setSession({ status: "loading" });
    try {
      const gate = await loadDriverGate(user.uid);
      if (current === generation.current) setSession({ status: "ready", user, gate, availability: "offline" });
    } catch (error) {
      console.warn("Lecture du profil impossible", error);
      if (current === generation.current) {
        setSession({ status: "error", user, message: "Impossible de lire votre profil. Vérifiez votre connexion et réessayez." });
      }
    }
  }, []);

  useEffect(() => onAuthStateChanged(getFirebaseAuth(), (user) => void resolve(user)), [resolve]);

  // Fiche chauffeur en temps réel (lot M3) : suspension, refus ou validation par l'admin pris en
  // compte en quelques secondes ; l'écoute s'arrête dès que la session change ou se ferme.
  const liveUid = session.status === "ready" && session.gate.kind !== "not-driver" ? session.user.uid : null;
  useEffect(() => {
    if (!liveUid) return;
    return subscribeDriver(
      liveUid,
      (driver) => {
        setSession((current) => {
          if (current.status !== "ready" || current.user.uid !== liveUid) return current;
          const gate = resolveDriverGate("driver", driver?.status);
          const availability = gate.kind === "active" ? (driver?.availability ?? "offline") : "offline";
          const sameGate =
            current.gate.kind === gate.kind &&
            (gate.kind !== "blocked" || (current.gate.kind === "blocked" && current.gate.status === gate.status));
          return sameGate && current.availability === availability ? current : { ...current, gate, availability };
        });
      },
      (error) => console.warn("Écoute de la fiche chauffeur interrompue", error)
    );
  }, [liveUid]);

  const refresh = useCallback(async () => {
    await resolve(getFirebaseAuth().currentUser);
  }, [resolve]);

  const signOut = useCallback(async (force = false): Promise<"ok" | "push-failed"> => {
    const user = getFirebaseAuth().currentUser;
    if (user && !force) {
      try {
        // /api/push/unregister AVANT signOut : le jeton Firebase est encore valide.
        await unregisterFromPush(await user.getIdToken());
      } catch (error) {
        console.warn("Désinscription des notifications impossible", error);
        return "push-failed";
      }
    }
    const uid = user?.uid;
    clearPushVerification();
    // Plus aucune position n'est partagée une fois déconnecté : verrou (aucun redémarrage pendant la
    // déconnexion), puis arrêt, AVANT la fin de la session.
    setLocationLocked(true);
    try {
      await stopRideLocation();
      await cancelAllReminders();
      await signOutEverywhere();
    } catch (error) {
      setLocationLocked(false); // toujours connecté : le partage peut reprendre
      throw error;
    }
    await clearLocalUserData(uid);
    return "ok";
  }, []);

  const closeLocalSession = useCallback(async () => {
    const uid = getFirebaseAuth().currentUser?.uid;
    clearPushVerification();
    setLocationLocked(true);
    await stopRideLocation();
    await cancelAllReminders();
    try {
      await signOutEverywhere();
    } catch {
      // Le compte n'existe plus côté serveur : la session locale est de toute façon invalide.
    }
    await clearLocalUserData(uid);
  }, []);

  const value = useMemo(() => ({ session, refresh, signOut, closeLocalSession }), [session, refresh, signOut, closeLocalSession]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession doit être utilisé dans SessionProvider");
  return ctx;
}
