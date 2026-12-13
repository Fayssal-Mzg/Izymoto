import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import * as Notifications from "expo-notifications";
import {
  allReminderIdentifiers,
  diffReminders,
  getPushPermission,
  isReminderIdentifier,
  isValidBookingId,
  planReminders,
  reminderContent,
  reminderIdentifier,
  remindersAfterListenError,
  scheduledFireAt,
  subscribeTrackedBookings,
  type ReminderSource,
  type ScheduledReminder,
} from "@izymoto/shared";

// Rappels avant départ (lot M3f) : notifications locales programmées, uniquement avec la permission.
// Seules les notifications dont l'identifiant commence par `ride_reminder:` sont lues ou annulées.
// Toutes les opérations passent par une file : une annulation (déconnexion) n'est jamais dépassée par
// une synchronisation lancée avant elle.

let queue: Promise<void> = Promise.resolve();
let epoch = 0;

function enqueue(task: () => Promise<void>): Promise<void> {
  queue = queue.then(task, task).catch((error) => console.warn("Rappels : opération impossible", error));
  return queue;
}

async function scheduledReminders(): Promise<ScheduledReminder[]> {
  const all = await Notifications.getAllScheduledNotificationsAsync();
  return all.filter((n) => isReminderIdentifier(n.identifier)).map((n) => ({ identifier: n.identifier, fireAt: scheduledFireAt(n.trigger) }));
}

async function cancelIds(ids: string[]): Promise<void> {
  for (const id of ids) await Notifications.cancelScheduledNotificationAsync(id);
}

// Annule tous les rappels (déconnexion, déconnexion forcée, compte non actif).
export function cancelAllReminders(): Promise<void> {
  epoch += 1;
  return enqueue(async () => cancelIds(allReminderIdentifiers(await scheduledReminders())));
}

// Annule le rappel d'une seule course (course annulée reçue au premier plan).
export function cancelReminderFor(bookingId: unknown): Promise<void> {
  if (!isValidBookingId(bookingId)) return Promise.resolve();
  return enqueue(() => Notifications.cancelScheduledNotificationAsync(reminderIdentifier(bookingId)));
}

// Aligne les rappels programmés sur les courses assignées. Sans permission : rien n'est programmé.
export function syncReminders(rides: readonly ReminderSource[], uid: string): Promise<void> {
  const mine = epoch;
  return enqueue(async () => {
    if (mine !== epoch) return;
    const permission = await getPushPermission();
    if (mine !== epoch) return;
    if (permission !== "granted") {
      await cancelIds(allReminderIdentifiers(await scheduledReminders()));
      return;
    }
    const { cancel, schedule } = diffReminders(planReminders(rides, uid, Date.now()), await scheduledReminders());
    await cancelIds(cancel);
    for (const item of schedule) {
      if (mine !== epoch) return;
      const content = reminderContent({ bookingId: item.bookingId, reservationDate: item.reservationDate });
      if (!content) continue;
      await Notifications.scheduleNotificationAsync({
        identifier: item.identifier,
        content: { title: content.title, body: content.body, data: content.data },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: item.fireAt, channelId: "default" },
      });
    }
  });
}

const refreshListeners = new Set<() => void>();

// À appeler quand la permission vient d'être accordée : relance une synchronisation.
export function requestRemindersRefresh(): void {
  refreshListeners.forEach((listener) => listener());
}

// Synchronisation à chaque changement de mes courses, au retour au premier plan et à l'octroi de la
// permission. `uid` null (compte non actif, déconnecté) : aucun rappel.
export function useRideReminders(uid: string | null): void {
  const rides = useRef<ReminderSource[]>([]);

  useEffect(() => {
    if (!uid) {
      rides.current = [];
      return;
    }
    const sync = () => void syncReminders(rides.current, uid);
    const stop = subscribeTrackedBookings(
      uid,
      (next) => {
        rides.current = next;
        sync();
      },
      (error) => {
        console.warn("Écoute des courses (rappels) interrompue", error);
        const next = remindersAfterListenError(rides.current, error);
        rides.current = [...next.rides];
        if (next.resync) sync();
      }
    );
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") sync();
    });
    refreshListeners.add(sync);
    return () => {
      stop();
      appState.remove();
      refreshListeners.delete(sync);
    };
  }, [uid]);
}
