import { useEffect, useRef } from "react";
import { Stack, useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  configureForegroundNotifications,
  getPushPermission,
  missingConfig,
  pathFromNotificationData,
  registerForPush,
} from "@izymoto/shared";
import { SessionProvider, useSession } from "../src/session";
import { takePendingPath } from "../src/pending";
import { PUSH_INTRO_KEY } from "../src/constants";
import { Body, Screen, Title, colors } from "../src/ui";

configureForegroundNotifications();

// Notifications : enregistrement silencieux si la permission est déjà accordée, écran
// d'explication sinon (jamais la fenêtre système en premier) ; ouverture d'une course au
// toucher d'une notification ; lien reçu à froid.
function Bootstrap() {
  const { session } = useSession();
  const router = useRouter();
  const handled = useRef<string | null>(null);
  const lastResponse = Notifications.useLastNotificationResponse();
  const active = session.status === "ready" && session.gate.kind === "active";
  const user = session.status === "ready" ? session.user : null;

  useEffect(() => {
    if (!active || !user) return;
    let cancelled = false;
    void (async () => {
      try {
        const permission = await getPushPermission();
        if (cancelled) return;
        if (permission === "granted") {
          await registerForPush(await user.getIdToken(), "chauffeur");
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
  }, [active, user, router]);

  useEffect(() => {
    if (!active) return;
    const path = takePendingPath();
    if (path) router.push(path as never);
  }, [active, router]);

  useEffect(() => {
    if (!active || !lastResponse) return;
    if (lastResponse.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = lastResponse.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;
    // Chemin issu de la liste blanche ; `bookingId` validé ; la course est relue avec le jeton.
    router.push(pathFromNotificationData(lastResponse.notification.request.content.data) as never);
  }, [active, lastResponse, router]);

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
          <Stack.Screen name="notifications" options={{ title: "Notifications", presentation: "modal" }} />
        </Stack.Protected>
        <Stack.Protected guard={kind === "not-driver"}>
          <Stack.Screen name="non-chauffeur" options={{ title: "Compte", headerBackVisible: false }} />
        </Stack.Protected>
        <Stack.Protected guard={kind === "pending" || kind === "blocked"}>
          <Stack.Screen name="attente" options={{ title: "Votre compte", headerBackVisible: false }} />
        </Stack.Protected>
        <Stack.Protected guard={session.status === "ready"}>
          <Stack.Screen name="profil" options={{ title: "Mon profil" }} />
        </Stack.Protected>
      </Stack>
      <Bootstrap />
    </>
  );
}

export default function RootLayout() {
  const missing = missingConfig();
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
      <RootStack />
    </SessionProvider>
  );
}
