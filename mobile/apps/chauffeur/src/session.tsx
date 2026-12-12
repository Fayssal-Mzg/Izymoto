import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  getFirebaseAuth,
  loadDriverGate,
  setNotificationsVisible,
  signOutEverywhere,
  unregisterFromPush,
  type DriverGate,
} from "@izymoto/shared";

// Session de l'appli : utilisateur Firebase + situation chauffeur (lue, jamais écrite).

export type Session =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "error"; user: User; message: string }
  | { status: "ready"; user: User; gate: DriverGate };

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

  const resolve = useCallback(async (user: User | null) => {
    const current = ++generation.current;
    setNotificationsVisible(user !== null);
    if (!user) {
      setSession({ status: "signedOut" });
      return;
    }
    setSession({ status: "loading" });
    try {
      const gate = await loadDriverGate(user.uid);
      if (current === generation.current) setSession({ status: "ready", user, gate });
    } catch (error) {
      console.warn("Lecture du profil impossible", error);
      if (current === generation.current) {
        setSession({ status: "error", user, message: "Impossible de lire votre profil. Vérifiez votre connexion et réessayez." });
      }
    }
  }, []);

  useEffect(() => onAuthStateChanged(getFirebaseAuth(), (user) => void resolve(user)), [resolve]);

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
    await signOutEverywhere();
    return "ok";
  }, []);

  const closeLocalSession = useCallback(async () => {
    try {
      await signOutEverywhere();
    } catch {
      // Le compte n'existe plus côté serveur : la session locale est de toute façon invalide.
    }
  }, []);

  const value = useMemo(() => ({ session, refresh, signOut, closeLocalSession }), [session, refresh, signOut, closeLocalSession]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession doit être utilisé dans SessionProvider");
  return ctx;
}
