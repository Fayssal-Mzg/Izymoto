import * as Notifications from "expo-notifications";
import { isPushVerify } from "@izymoto/shared";
import { shouldDisplayNotification } from "./notificationFilter";

// Affichage des notifications au premier plan (remplace `configureForegroundNotifications` de packages/shared,
// qui ne connaît ni le profil client ni le destinataire).
//
// Règles : rien n'est affiché sans compte client ACTIF (session prête, profil complet, ni chauffeur ni admin) ;
// la vérification d'appareil `push_verify` n'est jamais affichée ; si la notification porte un uid destinataire
// (`uid` ou `recipientUid` dans `data`) différent du compte courant, elle n'est pas affichée. Le serveur n'envoie
// aucun uid aujourd'hui (lib/push/send.ts) : sans uid, la notification n'est pas bloquée sur ce critère.

let currentUid: string | null = null;

// Appelé par la session : uid du compte client actif, null sinon.
export function setNotificationAccount(uid: string | null): void {
  currentUid = uid;
}

export function configureClientNotifications(): void {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const show = shouldDisplayNotification(currentUid, notification.request.content.data, isPushVerify);
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
    },
  });
}
