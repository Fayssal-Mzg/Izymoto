import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  clearPushVerification,
  getFirebaseAuth,
  signOutEverywhere,
  unregisterFromPush,
} from "@izymoto/shared";
import { loadClientGate } from "./clientProfile";
import { setNotificationAccount } from "./notifications";
import { PENDING_ORDER_KEY, PUSH_INTRO_KEY, WELCOME_SEEN_KEY } from "./constants";
import { RECENTS_KEY } from "./trip/recents";
import { SHARES_KEY } from "./ride/share";
import type { ClientGate } from "./profile";
import { clearDraft } from "./trip/draft";
import { clearLastBooking } from "./payment/lastBooking";

// Données locales d'un compte (écran d'explication des notifications, dernières adresses, trajet en cours) : effacées à la déconnexion et à la
// suppression du compte, pour qu'elles ne survivent pas sur un téléphone partagé.
async function clearLocalUserData(uid: string | undefined): Promise<void> {
  clearLastBooking();
  if (!uid) return;
  await AsyncStorage.removeItem(PUSH_INTRO_KEY + uid).catch(() => undefined);
  await AsyncStorage.removeItem(RECENTS_KEY + uid).catch(() => undefined);
  await AsyncStorage.removeItem(PENDING_ORDER_KEY + uid).catch(() => undefined);
  await AsyncStorage.removeItem(SHARES_KEY + uid).catch(() => undefined);
  clearDraft();
}

// Session de l'appli : utilisateur Firebase + situation du profil client (lue ; écrite seulement par l'écran de profil).
export type Session =
  | { status: "loading" }
  | { status: "signedOut"; welcomeSeen: boolean }
  | { status: "error"; user: User; message: string }
  | { status: "ready"; user: User; gate: ClientGate };

interface SessionContextValue {
  session: Session;
  refresh: () => Promise<void>;
  // Relit le profil SANS écran de chargement (la pile d'écrans reste en place) : après une vérification du téléphone.
  reloadGate: () => Promise<void>;
  markWelcomeSeen: () => Promise<void>;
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
    // Changement d'utilisateur (ou déconnexion) : plus aucune vérification d'appareil n'est attendue, et rien
    // de l'ancien compte ne reste sur le téléphone (brouillon de trajet, dernières adresses) même si la session
    // a pris fin sans déconnexion volontaire (jeton révoqué, compte supprimé ailleurs).
    const previousUid = lastUid.current;
    if ((user?.uid ?? null) !== previousUid) {
      clearPushVerification();
      if (previousUid) {
        clearDraft();
        void clearLocalUserData(previousUid);
      }
    }
    lastUid.current = user?.uid ?? null;
    if (!user) {
      const seen = await AsyncStorage.getItem(WELCOME_SEEN_KEY).catch(() => null);
      if (current === generation.current) setSession({ status: "signedOut", welcomeSeen: seen === "1" });
      return;
    }
    setSession({ status: "loading" });
    try {
      const gate = await loadClientGate(user.uid);
      if (current === generation.current) setSession({ status: "ready", user, gate });
    } catch (error) {
      console.warn("Lecture du profil impossible", error);
      if (current === generation.current) {
        setSession({ status: "error", user, message: "Impossible de lire votre profil. Vérifiez votre connexion et réessayez." });
      }
    }
  }, []);

  useEffect(() => onAuthStateChanged(getFirebaseAuth(), (user) => void resolve(user)), [resolve]);

  // Notifications affichées seulement pour un compte client actif (session prête, profil complet).
  const activeUid = session.status === "ready" && session.gate.kind === "active" ? session.user.uid : null;
  useEffect(() => {
    setNotificationAccount(activeUid);
    return () => setNotificationAccount(null);
  }, [activeUid]);

  // Retour au premier plan : la décision client / pas client est relue (un compte devenu chauffeur ou admin
  // perd l'accès). Relecture silencieuse (sans écran de chargement) ; une erreur de lecture ne change rien.
  const readyUid = session.status === "ready" ? session.user.uid : null;
  useEffect(() => {
    if (!readyUid) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      void loadClientGate(readyUid)
        .then((gate) =>
          setSession((current) =>
            current.status === "ready" && current.user.uid === readyUid && JSON.stringify(current.gate) !== JSON.stringify(gate)
              ? { ...current, gate }
              : current
          )
        )
        .catch((error) => console.warn("Relecture du profil impossible", error));
    });
    return () => subscription.remove();
  }, [readyUid]);

  const refresh = useCallback(async () => {
    await resolve(getFirebaseAuth().currentUser);
  }, [resolve]);

  const reloadGate = useCallback(async () => {
    const user = getFirebaseAuth().currentUser;
    if (!user) return;
    const gate = await loadClientGate(user.uid);
    setSession((current) => (current.status === "ready" && current.user.uid === user.uid ? { ...current, gate } : current));
  }, []);

  const markWelcomeSeen = useCallback(async () => {
    await AsyncStorage.setItem(WELCOME_SEEN_KEY, "1").catch(() => undefined);
    setSession((current) => (current.status === "signedOut" ? { status: "signedOut", welcomeSeen: true } : current));
  }, []);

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
    await signOutEverywhere();
    await clearLocalUserData(uid);
    return "ok";
  }, []);

  const closeLocalSession = useCallback(async () => {
    const uid = getFirebaseAuth().currentUser?.uid;
    clearPushVerification();
    try {
      await signOutEverywhere();
    } catch {
      // Le compte n'existe plus côté serveur : la session locale est de toute façon invalide.
    }
    await clearLocalUserData(uid);
  }, []);

  const value = useMemo(
    () => ({ session, refresh, reloadGate, markWelcomeSeen, signOut, closeLocalSession }),
    [session, refresh, reloadGate, markWelcomeSeen, signOut, closeLocalSession]
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession doit être utilisé dans SessionProvider");
  return ctx;
}
