import "../src/location/task";
import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { Stack, useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  apiBaseUrlRaw,
  canManageDocuments,
  configureForegroundNotifications,
  firebaseConfig,
  getPushPermission,
  handlePushVerifyNotification,
  isPushVerify,
  isValidBookingId,
  notificationHandledKey,
  missingConfig,
  onPushTokenChanged,
  pathFromNotificationData,
  registerForPush,
  shouldResync,
} from "@izymoto/shared";
import { variantConfigProblems } from "../config-guard";
import { SessionProvider, useSession } from "../src/session";
import { LocationPrompter, LocationShareProvider } from "../src/location/provider";
import { takePendingPath } from "../src/pending";
import { cancelAllReminders, cancelReminderFor, useRideReminders } from "../src/reminders";
import { PUSH_INTRO_KEY, PUSH_RESYNC_MIN_GAP_MS } from "../src/constants";
import { Body, Screen, Title, colors } from "../src/ui";

configureForegroundNotifications();

// Notifications : enregistrement silencieux si la permission est déjà accordée (au lancement, au retour
// au premier plan et au changement de jeton), écran d'explication sinon (jamais la fenêtre système en
// premier) ; vérification d'appareil `push_verify` (jamais affichée ni routée) ; ouverture d'une course
// au toucher d'une notification « nouvelle course », « course annulée » ou rappel (navigation seulement, sans aucune action) ; lien reçu à froid.
function Bootstrap() {
  const { session } = useSession();
  const router = useRouter();
  const handled = useRef<string | null>(null);
  const lastSyncAt = useRef<number | null>(null);
  const syncing = useRef(false);
  const lastResponse = Notifications.useLastNotificationResponse();
  const active = session.status === "ready" && session.gate.kind === "active";
  const user = session.status === "ready" ? session.user : null;

  // Rappels avant départ (M3f) : programmés seulement pour un compte actif et avec la permission.
  useRideReminders(active && user ? user.uid : null);
  // Déconnexion, déconnexion forcée, compte non actif : plus aucun rappel. L'état « chargement » ou
  // « erreur » (relecture du profil) ne les annule pas.
  const reminderGate = session.status === "signedOut" ? "out" : session.status === "ready" && session.gate.kind !== "active" ? "inactive" : "ok";
  useEffect(() => {
    if (reminderGate !== "ok") void cancelAllReminders();
  }, [reminderGate]);

  // Réenregistre l'appareil (parade du détournement de jeton, lot 2.3 / D-022). Un 202 du serveur est
  // mémorisé par `registerForPush` : le défi reçu ensuite est renvoyé à /api/push/verify.
  const syncPush = useCallback(
    async (force: boolean) => {
      if (!active || !user || syncing.current) return;
      if (!force && !shouldResync(lastSyncAt.current, Date.now(), PUSH_RESYNC_MIN_GAP_MS)) return;
      syncing.current = true;
      lastSyncAt.current = Date.now();
      try {
        if ((await getPushPermission()) === "granted") await registerForPush(await user.getIdToken(), "chauffeur");
      } catch (error) {
        console.warn("Notifications : réenregistrement impossible", error);
      } finally {
        syncing.current = false;
      }
    },
    [active, user]
  );

  useEffect(() => {
    if (!active || !user) return;
    let cancelled = false;
    void (async () => {
      try {
        const permission = await getPushPermission();
        if (cancelled) return;
        if (permission === "granted") {
          await syncPush(true);
        } else if (permission === "undetermined") {
          const dismissed = await AsyncStorage.getItem(PUSH_INTRO_KEY + user.uid).catch(() => null);
          if (!dismissed && !cancelled) router.push("/notifications");
        }
      } catch (error) {
        console.warn("Notifications : initialisation impossible", error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, user, router, syncPush]);

  // Retour au premier plan et changement de jeton : réenregistrement.
  useEffect(() => {
    if (!active) return;
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncPush(false);
    });
    const stopToken = onPushTokenChanged(() => void syncPush(true));
    return () => {
      appState.remove();
      stopToken();
    };
  }, [active, syncPush]);

  // Notification `push_verify` reçue au premier plan : renvoi du défi, seulement si cette appli vient de
  // recevoir le 202 correspondant (sinon sans effet). La notification n'est jamais affichée.
  useEffect(() => {
    if (!user) return;
    const subscription = Notifications.addNotificationReceivedListener((notification) => {
      const data = notification.request.content.data;
      // Course annulée reçue au premier plan : son rappel local est retiré (aucune autre action).
      if (data && typeof data === "object" && (data as { type?: unknown }).type === "ride_cancelled") {
        const { bookingId } = data as { bookingId?: unknown };
        if (isValidBookingId(bookingId)) void cancelReminderFor(bookingId);
        return;
      }
      if (!isPushVerify(data)) return;
      void user
        .getIdToken()
        .then((token) => handlePushVerifyNotification(token, data))
        .catch((error) => console.warn("Vérification d'appareil impossible", error));
    });
    return () => subscription.remove();
  }, [user]);

  useEffect(() => {
    if (!active) return;
    const path = takePendingPath();
    if (path) router.push(path as never);
  }, [active, router]);

  useEffect(() => {
    if (!active || !lastResponse || !user) return;
    if (lastResponse.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = notificationHandledKey(lastResponse.notification.request.identifier, lastResponse.notification.date);
    if (handled.current === id) return;
    handled.current = id;
    const data = lastResponse.notification.request.content.data;
    if (isPushVerify(data)) {
      // Toucher la notification de vérification : renvoi du défi (même condition), jamais de navigation.
      void user
        .getIdToken()
        .then((token) => handlePushVerifyNotification(token, data))
        .catch((error) => console.warn("Vérification d'appareil impossible", error));
      return;
    }
    // Chemin issu de la liste blanche ; `bookingId` validé ; ouvrir la course n'accepte rien.
    router.push(pathFromNotificationData(data) as never);
  }, [active, lastResponse, router, user]);

  return null;
}

function RootStack() {
  const { session } = useSession();
  const kind = session.status === "ready" ? session.gate.kind : null;
  return (
    <>
      <Stack screenOptions={{ headerStyle: { backgroundColor: colors.cream }, headerTintColor: colors.navy, contentStyle: { backgroundColor: colors.cream } }}>
        <Stack.Protected guard={session.status === "loading" || session.status === "error"}>
          <Stack.Screen name="loading" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={session.status === "signedOut"}>
          <Stack.Screen name="login" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={kind === "active"}>
          <Stack.Screen name="index" options={{ title: "Izymoto Chauffeur" }} />
          <Stack.Screen name="course/[bookingId]" options={{ title: "Course" }} />
          <Stack.Screen name="mes-courses" options={{ title: "Mes courses" }} />
          <Stack.Screen name="gains" options={{ title: "Mes gains" }} />
          <Stack.Screen name="aide" options={{ title: "Aide" }} />
          <Stack.Screen name="notifications" options={{ title: "Notifications", presentation: "modal" }} />
          <Stack.Screen name="permission-position" options={{ title: "Position", presentation: "modal" }} />
        </Stack.Protected>
        <Stack.Protected guard={kind === "not-driver"}>
          <Stack.Screen name="non-chauffeur" options={{ title: "Compte", headerBackVisible: false }} />
        </Stack.Protected>
        <Stack.Protected guard={kind === "pending" || kind === "blocked"}>
          <Stack.Screen name="attente" options={{ title: "Votre compte", headerBackVisible: false }} />
        </Stack.Protected>
        {/* Documents (lot M3c) : comptes actifs ET en attente ; jamais un compte refusé ou suspendu. */}
        <Stack.Protected guard={canManageDocuments(kind)}>
          <Stack.Screen name="documents" options={{ title: "Mes documents" }} />
        </Stack.Protected>
        <Stack.Protected guard={session.status === "ready"}>
          <Stack.Screen name="profil" options={{ title: "Mon profil" }} />
        </Stack.Protected>
      </Stack>
      <Bootstrap />
      <LocationPrompter />
    </>
  );
}

export default function RootLayout() {
  const missing = missingConfig();
  // Garde-fou : variante, profil, canal de mises à jour et serveur visé doivent concorder (staging jamais vers la production).
  const extra = Constants.expoConfig?.extra as { buildProfile?: string | null; appVariant?: string | null } | undefined;
  const buildProfile = extra?.buildProfile ?? undefined;
  const forbidden = variantConfigProblems({
    variant: extra?.appVariant,
    profile: buildProfile,
    // Canal figé dans la compilation native : un binaire preview / development ne peut pas se faire passer pour la production.
    channel: Updates.channel,
    firebaseProjectId: firebaseConfig.projectId,
    apiBaseUrl: apiBaseUrlRaw,
    authDomain: firebaseConfig.authDomain,
    storageBucket: firebaseConfig.storageBucket,
  });
  if (forbidden.length > 0) {
    return (
      <Screen>
        <Title>Configuration refusée</Title>
        <Body>Cette version est mal configurée (variante, profil ou serveur incohérents) et ne peut pas démarrer.</Body>
        <Body muted>{forbidden.join("\n")}</Body>
      </Screen>
    );
  }
  if (missing.length > 0) {
    return (
      <Screen>
        <Title>Configuration incomplète</Title>
        <Body>Cette version de l'application n'est pas configurée. Variables manquantes :</Body>
        <Body muted>{missing.join("\n")}</Body>
      </Screen>
    );
  }
  return (
    <SessionProvider>
      <LocationShareProvider>
        <RootStack />
      </LocationShareProvider>
    </SessionProvider>
  );
}
