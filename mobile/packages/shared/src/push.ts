import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { apiPost } from "./apiClient";
import { apiBaseUrlRaw } from "./config";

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
    handleNotification: async () => ({
      shouldShowBanner: notificationsVisible,
      shouldShowList: notificationsVisible,
      shouldPlaySound: notificationsVisible,
      shouldSetBadge: false,
    }),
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

// Enregistre l'appareil pour le compte du jeton Firebase. Renvoie false si impossible
// (simulateur, permission refusée).
export async function registerForPush(idToken: string, app: PushApp): Promise<boolean> {
  if ((await getPushPermission()) !== "granted") return false;
  await ensureAndroidChannel();
  const token = await currentExpoToken();
  if (!token) return false;
  await apiPost(apiBaseUrlRaw ?? "", "/api/push/register", idToken, {
    token,
    platform: Platform.OS === "ios" ? "ios" : "android",
    app,
  });
  await AsyncStorage.setItem(TOKEN_KEY, token).catch(() => undefined);
  return true;
}

// Retire l'appareil du compte. À appeler AVANT la déconnexion (le jeton Firebase est encore
// valide). Lève une erreur si le serveur n'a pas pu être joint : l'écran propose de réessayer.
export async function unregisterFromPush(idToken: string): Promise<void> {
  let token = await AsyncStorage.getItem(TOKEN_KEY).catch(() => null);
  if (!token && (await getPushPermission().catch(() => "denied" as PushPermission)) === "granted") {
    token = await currentExpoToken().catch(() => null);
  }
  if (!token) return;
  await apiPost(apiBaseUrlRaw ?? "", "/api/push/unregister", idToken, { token });
  await AsyncStorage.removeItem(TOKEN_KEY).catch(() => undefined);
}
