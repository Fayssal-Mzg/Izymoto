import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { Stack, usePathname, useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  apiBaseUrlRaw,
  firebaseConfig,
  getPushPermission,
  handlePushVerifyNotification,
  isPushVerify,
  missingConfig,
  notificationHandledKey,
  onPushTokenChanged,
  registerForPush,
  shouldResync,
} from "@izymoto/shared";
import { getApp } from "@react-native-firebase/app";
import { StripeProvider } from "@stripe/stripe-react-native";
import { stripeKeyProblems, variantConfigProblems } from "../config-guard";
import { clientApi } from "../src/api/instance";
import { finalizePending } from "../src/payment/finalize";
import { setLastBooking } from "../src/payment/lastBooking";
import { courseHref, courseHrefFromNotification } from "../src/ride/links";
import { isRideId, pickActiveRide } from "../src/ride/ride";
import { pendingStoreForCurrentUser } from "../src/payment/useCheckout";
import { STRIPE_PUBLISHABLE_KEY } from "../src/payment/stripeConfig";
import { clearDraft } from "../src/trip/draft";
import { nativeFirebaseProblems } from "../src/nativeFirebaseGuard";
import { SessionProvider, useSession } from "../src/session";
import { configureClientNotifications } from "../src/notifications";
import { takePendingPath } from "../src/pending";
import { PUSH_INTRO_KEY, PUSH_RESYNC_MIN_GAP_MS } from "../src/constants";
import { Body, Screen, Title, colors } from "../src/ui";

configureClientNotifications();

// Notifications : enregistrement silencieux (`app: "client"`) si la permission est déjà accordée (au lancement,
// au retour au premier plan et au changement de jeton), écran d'explication sinon (jamais la fenêtre système en
// premier, et seulement une fois connecté avec un profil complet) ; vérification d'appareil `push_verify` (jamais
// affichée ni routée) ; lien reçu à froid ouvert une fois la session prête. Le toucher d'une notification de
// course ouvre l'écran de cette course (M4e), sans jamais déclencher d'action.
function Bootstrap() {
  const { session } = useSession();
  const router = useRouter();
  const handled = useRef<string | null>(null);
  const lastSyncAt = useRef<number | null>(null);
  const syncing = useRef(false);
  const lastResponse = Notifications.useLastNotificationResponse();
  const active = session.status === "ready" && session.gate.kind === "active";
  const user = session.status === "ready" ? session.user : null;
  const phoneUnverified = session.status === "ready" && session.gate.kind === "active" && !session.gate.phoneVerified;
  const phonePromptedFor = useRef<string | null>(null);
  const resumedFor = useRef<string | null>(null);

  // Reprise du paiement (M4d) : si l'appli a été fermée entre la confirmation du paiement et la création de la
  // réservation, `finalize` est relancé une fois par compte et par lancement (idempotent ; le webhook du serveur fait
  // aussi le travail). Une commande jamais autorisée est simplement abandonnée, sans rien afficher.
  useEffect(() => {
    if (!active || !user || resumedFor.current === user.uid) return;
    resumedFor.current = user.uid;
    const store = pendingStoreForCurrentUser();
    if (!store) return;
    void finalizePending({ readPending: () => store.read(), clearPending: () => store.clear(), finalize: (id) => clientApi.finalizeOrder(id) }, "resume")
      .then((result) => {
        if (result.kind !== "done") return;
        setLastBooking(result.reservationId);
        clearDraft();
        router.push((isRideId(result.bookingId) ? courseHref(result.bookingId) : "/") as never);
      })
      .catch((error) => console.warn("Reprise du paiement impossible", error));
  }, [active, user, router]);

  // Reprise de la course (M4e) : appli relancée pendant une course active -> retour direct à l'écran de la course.
  // Une fois par compte et par lancement ; sans effet si l'écran de la course est déjà ouvert ou si un lien/une
  // notification a déjà désigné un écran. Lecture seule : aucune action n'est déclenchée.
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  const rideResumedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!active || !user || rideResumedFor.current === user.uid) return;
    rideResumedFor.current = user.uid;
    let cancelled = false;
    void clientApi
      .upcomingRides()
      .then((rides) => {
        const found = pickActiveRide(rides, Date.now());
        if (!cancelled && found && pathRef.current !== "/course") router.push(courseHref(found.id) as never);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active, user, router]);

  // Téléphone non vérifié : écran de vérification par SMS proposé une fois par compte et par lancement (« Plus tard »
  // possible ; la vérification est de toute façon exigée avant la première commande). Ouvert AVANT l'explication des
  // notifications (empilée par-dessus ci-dessous), qui s'affiche donc en premier.
  useEffect(() => {
    if (!phoneUnverified || !user || phonePromptedFor.current === user.uid) return;
    phonePromptedFor.current = user.uid;
    router.push("/verifier-telephone");
  }, [phoneUnverified, user, router]);

  const syncPush = useCallback(
    async (force: boolean) => {
      if (!active || !user || syncing.current) return;
      if (!force && !shouldResync(lastSyncAt.current, Date.now(), PUSH_RESYNC_MIN_GAP_MS)) return;
      syncing.current = true;
      lastSyncAt.current = Date.now();
      try {
        if ((await getPushPermission()) === "granted") await registerForPush(await user.getIdToken(), "client");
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

  // Toucher d'une notification de course (M4e) : ouvre l'écran de la course désignée (identifiant validé). Rien
  // d'autre : la course est relue auprès du serveur, qui ne renvoie que celles du compte.
  // Toucher de la notification `push_verify` : renvoi du défi (même condition), jamais de navigation.
  useEffect(() => {
    if (!active || !lastResponse || !user) return;
    if (lastResponse.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
    const id = notificationHandledKey(lastResponse.notification.request.identifier, lastResponse.notification.date);
    if (handled.current === id) return;
    handled.current = id;
    const data = lastResponse.notification.request.content.data;
    const rideHref = courseHrefFromNotification(data);
    if (rideHref) {
      router.push(rideHref as never);
      return;
    }
    if (!isPushVerify(data)) return;
    void user
      .getIdToken()
      .then((token) => handlePushVerifyNotification(token, data))
      .catch((error) => console.warn("Vérification d'appareil impossible", error));
  }, [active, lastResponse, user, router]);

  return null;
}

function RootStack() {
  const { session } = useSession();
  const kind = session.status === "ready" ? session.gate.kind : null;
  const signedOut = session.status === "signedOut";
  const welcomeSeen = session.status === "signedOut" && session.welcomeSeen;
  return (
    <>
      <Stack screenOptions={{ headerStyle: { backgroundColor: colors.cream }, headerTintColor: colors.navy, contentStyle: { backgroundColor: colors.cream } }}>
        <Stack.Protected guard={session.status === "loading" || session.status === "error"}>
          <Stack.Screen name="loading" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={signedOut && !welcomeSeen}>
          <Stack.Screen name="welcome" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={signedOut && welcomeSeen}>
          <Stack.Screen name="login" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={kind === "needs-profile"}>
          <Stack.Screen name="completer-profil" options={{ title: "Votre profil", headerBackVisible: false }} />
        </Stack.Protected>
        <Stack.Protected guard={kind === "active"}>
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="recherche" options={{ title: "Recherche" }} />
          <Stack.Screen name="carte" options={{ title: "Choisir sur la carte" }} />
          <Stack.Screen name="proposition" options={{ title: "Votre course" }} />
          <Stack.Screen name="paiement" options={{ title: "Paiement", headerBackVisible: false, gestureEnabled: false }} />
          <Stack.Screen name="course" options={{ headerShown: false, gestureEnabled: false }} />
          <Stack.Screen name="suivi/[token]" options={{ title: "Suivi d'un trajet" }} />
          <Stack.Screen name="mes-courses" options={{ title: "Mes courses" }} />
          <Stack.Screen name="detail-course" options={{ title: "Détail de la course" }} />
          <Stack.Screen name="recu" options={{ title: "Reçu" }} />
          <Stack.Screen name="lieux" options={{ title: "Lieux" }} />
          <Stack.Screen name="permission-position" options={{ title: "Position", presentation: "modal", headerBackVisible: false }} />
          <Stack.Screen name="compte" options={{ title: "Compte" }} />
          <Stack.Screen name="aide" options={{ title: "Aide" }} />
          <Stack.Screen name="notifications" options={{ title: "Notifications", presentation: "modal" }} />
          <Stack.Screen name="verifier-telephone" options={{ title: "Votre numéro" }} />
        </Stack.Protected>
        <Stack.Protected guard={kind === "not-client"}>
          <Stack.Screen name="non-client" options={{ title: "Compte", headerBackVisible: false }} />
        </Stack.Protected>
      </Stack>
      <Bootstrap />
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
  // Module natif des SMS : même projet Firebase que la session JavaScript (sinon refus de démarrer).
  let nativeProjectId: string | undefined;
  try {
    nativeProjectId = getApp().options.projectId;
  } catch {
    nativeProjectId = undefined;
  }
  if (missing.length === 0) forbidden.push(...nativeFirebaseProblems(nativeProjectId, firebaseConfig.projectId));
  // Clé Stripe de production (pk_live_) refusée hors variante prod ; toute valeur qui n'est pas une clé publiable aussi.
  forbidden.push(...stripeKeyProblems({ variant: extra?.appVariant, publishableKey: STRIPE_PUBLISHABLE_KEY }));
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
  const app = (
    <SessionProvider>
      <RootStack />
    </SessionProvider>
  );
  // Sans clé publiable (développement), pas de Stripe : le paiement annonce alors qu'il est indisponible.
  // Apple Pay plus tard (D-034) : aucun merchantIdentifier.
  return STRIPE_PUBLISHABLE_KEY ? <StripeProvider publishableKey={STRIPE_PUBLISHABLE_KEY}>{app}</StripeProvider> : app;
}
