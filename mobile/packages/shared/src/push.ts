import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { apiPost, apiPostWithStatus } from "./apiClient";
import { apiBaseUrlRaw } from "./config";
import { getFirebaseAuth } from "./firebase";
import { createVerificationTracker, isPushVerify } from "./pushVerify";

// Notifications (lot M1b) : jeton Expo enregistré via /api/push/register après la connexion
// et l'écran d'explication ; retiré via /api/push/unregister AVANT la déconnexion.

const TOKEN_KEY = "izymoto.push.token";

export type PushApp = "chauffeur" | "client";
export type PushPermission = "granted" | "denied" | "undetermined";

// Les notifications ne s'affichent que lorsqu'un compte est connecté (après une déconnexion
// forcée, le serveur peut encore en envoyer jusqu'à la prochaine connexion).
let notificationsVisible = false;

export function setNotificationsVisible(visible: boolean): void {
  notificationsVisible = visible;
}

export function configureForegroundNotifications(): void {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      // La notification de vérification d'appareil (push_verify) n'est jamais affichée au premier plan.
      const show = notificationsVisible && !isPushVerify(notification.request.content.data);
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
    },
  });
}

function toPermission(status: string): PushPermission {
  return status === "granted" ? "granted" : status === "denied" ? "denied" : "undetermined";
}

export async function getPushPermission(): Promise<PushPermission> {
  return toPermission((await Notifications.getPermissionsAsync()).status);
}

async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("default", {
    name: "Courses",
    importance: Notifications.AndroidImportance.HIGH,
  });
}

// À appeler uniquement après l'écran d'explication.
export async function requestPushPermission(): Promise<PushPermission> {
  await ensureAndroidChannel();
  return toPermission((await Notifications.requestPermissionsAsync()).status);
}

async function currentExpoToken(): Promise<string | null> {
  if (!Device.isDevice) return null; // simulateur : pas de jeton
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  const projectId = extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) throw new Error("Identifiant de projet EAS absent (variable EAS_PROJECT_ID).");
  return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
}

// Vérifications attendues : alimenté UNIQUEMENT par un 202 de /api/push/register reçu par cette appli.
const verification = createVerificationTracker();

export type PushRegistration = "registered" | "verification" | "skipped";

// Enregistre l'appareil pour le compte du jeton Firebase. "skipped" si impossible (simulateur,
// permission refusée) ; "verification" si le serveur (202) a envoyé un défi à l'appareil : il
// sera renvoyé à /api/push/verify à sa réception (`handlePushVerifyNotification`).
export async function registerForPush(idToken: string, app: PushApp): Promise<PushRegistration> {
  if ((await getPushPermission()) !== "granted") return "skipped";
  await ensureAndroidChannel();
  const token = await currentExpoToken();
  if (!token) return "skipped";
  const { status } = await apiPostWithStatus(apiBaseUrlRaw ?? "", "/api/push/register", idToken, {
    token,
    platform: Platform.OS === "ios" ? "ios" : "android",
    app,
  });
  await AsyncStorage.setItem(TOKEN_KEY, token).catch(() => undefined);
  if (status === 202) {
    verification.expect(token, getFirebaseAuth().currentUser?.uid ?? "");
    return "verification";
  }
  return "registered";
}

// Notification `push_verify` reçue (premier plan, ou toucher depuis l'arrière-plan) : renvoie le défi
// à /api/push/verify SEULEMENT si cette appli vient de recevoir le 202 correspondant. Sans effet sinon.
export async function handlePushVerifyNotification(idToken: string, data: unknown): Promise<boolean> {
  const request = verification.consume(data, getFirebaseAuth().currentUser?.uid ?? "");
  if (!request) return false;
  await apiPost(apiBaseUrlRaw ?? "", "/api/push/verify", idToken, request);
  return true;
}

// Oublie toute vérification attendue : changement d'utilisateur, déconnexion, suppression du compte.
export function clearPushVerification(): void {
  verification.clear();
}

// Jeton Expo renouvelé par le système : à réenregistrer.
export function onPushTokenChanged(listener: () => void): () => void {
  const subscription = Notifications.addPushTokenListener(() => listener());
  return () => subscription.remove();
}

// Retire l'appareil du compte. À appeler AVANT la déconnexion (le jeton Firebase est encore
// valide). Lève une erreur si le serveur n'a pas pu être joint : l'écran propose de réessayer.
export async function unregisterFromPush(idToken: string): Promise<void> {
  verification.clear();
  let token = await AsyncStorage.getItem(TOKEN_KEY).catch(() => null);
  if (!token && (await getPushPermission().catch(() => "denied" as PushPermission)) === "granted") {
    token = await currentExpoToken().catch(() => null);
  }
  if (!token) return;
  await apiPost(apiBaseUrlRaw ?? "", "/api/push/unregister", idToken, { token });
  await AsyncStorage.removeItem(TOKEN_KEY).catch(() => undefined);
}
