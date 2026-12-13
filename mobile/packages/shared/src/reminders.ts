import { isValidBookingId } from "./deepLinks";
import { departureMs, isPermissionDenied } from "./location";

// Rappel avant départ (lot M3f) : notification LOCALE programmée sur l'appareil. Fonctions pures, sans
// accès natif. Le contenu s'affiche sur l'écran verrouillé : il est construit uniquement à partir de
// `bookingId` et `reservationDate` (liste blanche), jamais d'un nom, téléphone, adresse, note ou montant.

export const REMINDER_LEAD_MINUTES = 60;
// Un rappel trop proche (moins d'une minute) n'est pas programmé.
export const REMINDER_MIN_AHEAD_MS = 60_000;
export const REMINDER_MAX = 20;
export const REMINDER_ID_PREFIX = "ride_reminder:";
export const REMINDER_TYPE = "ride_reminder";
// Au-delà de cet écart, un rappel déjà programmé est considéré comme décalé et reprogrammé.
export const REMINDER_DRIFT_MS = 60_000;

// Course telle que lue par `subscribeTrackedBookings` (champs bruts).
export interface ReminderSource {
  id: string;
  status: string;
  driverId: string;
  reservationDate: unknown;
}

export interface PlannedReminder {
  identifier: string;
  bookingId: string;
  // Instant de déclenchement (ms) : départ − 60 min.
  fireAt: number;
  reservationDate: Date;
}

export interface ReminderContent {
  title: string;
  body: string;
  data: { type: typeof REMINDER_TYPE; bookingId: string };
}

export const reminderIdentifier = (bookingId: string): string => `${REMINDER_ID_PREFIX}${bookingId}`;
export const isReminderIdentifier = (identifier: unknown): identifier is string =>
  typeof identifier === "string" && identifier.startsWith(REMINDER_ID_PREFIX);

// Courses assignées à ce chauffeur, départ lisible (Timestamp, Date ou chaîne ISO), rappel dans le futur :
// au plus 20, les plus proches d'abord. Les courses « en cours » n'ont pas de rappel.
export function planReminders(rides: readonly ReminderSource[], uid: string, now: number): PlannedReminder[] {
  if (!uid || !Number.isFinite(now)) return [];
  const planned: PlannedReminder[] = [];
  const seen = new Set<string>();
  for (const ride of rides) {
    if (ride.status !== "assigned" || ride.driverId !== uid || !isValidBookingId(ride.id) || seen.has(ride.id)) continue;
    const departure = departureMs(ride.reservationDate);
    if (departure === null) continue;
    const fireAt = departure - REMINDER_LEAD_MINUTES * 60_000;
    if (!(fireAt > now + REMINDER_MIN_AHEAD_MS)) continue;
    seen.add(ride.id);
    planned.push({ identifier: reminderIdentifier(ride.id), bookingId: ride.id, fireAt, reservationDate: new Date(departure) });
  }
  planned.sort((a, b) => a.fireAt - b.fireAt || a.bookingId.localeCompare(b.bookingId));
  return planned.slice(0, REMINDER_MAX);
}

// « 14 h 30 », heure de Paris ; null si l'heure ne peut pas être formatée.
export function parisTimeLabel(departure: number): string | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Paris",
      hourCycle: "h23",
      hour: "numeric",
      minute: "2-digit",
    }).formatToParts(new Date(departure));
    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    const minute = parts.find((p) => p.type === "minute")?.value;
    if (!Number.isFinite(hour) || !minute || !/^\d{2}$/.test(minute)) return null;
    return `${hour % 24} h ${minute}`;
  } catch {
    return null;
  }
}

// Contenu du rappel. Seuls `bookingId` et `reservationDate` de l'entrée sont lus : tout autre champ
// (nom, téléphone, adresse, notes, montant…) est ignoré. null si l'id ou la date sont invalides.
export function reminderContent(input: { bookingId: unknown; reservationDate: unknown }): ReminderContent | null {
  const bookingId = input.bookingId;
  const departure = departureMs(input.reservationDate);
  if (!isValidBookingId(bookingId) || departure === null) return null;
  const time = parisTimeLabel(departure);
  if (!time) return null;
  return {
    title: "Course dans 60 min",
    body: `Départ prévu à ${time}. Ouvrez Izymoto Chauffeur pour l'itinéraire.`,
    data: { type: REMINDER_TYPE, bookingId },
  };
}

// Rappel programmé, tel que lu sur l'appareil. `fireAt` : instant du déclenchement si lisible, sinon null.
export interface ScheduledReminder {
  identifier: string;
  fireAt: number | null;
}

// Instant d'un déclencheur de date renvoyé par le système (nombre, Date ou chaîne ISO), sinon null.
export function scheduledFireAt(trigger: unknown): number | null {
  if (typeof trigger !== "object" || trigger === null) return null;
  const t = trigger as { value?: unknown; date?: unknown };
  for (const raw of [t.value, t.date]) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 1e11) return raw;
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw.getTime();
    if (typeof raw === "string") {
      const ms = Date.parse(raw);
      if (!Number.isNaN(ms)) return ms;
    }
  }
  return null;
}

// Écart entre le plan et ce qui est programmé. Ne concerne que les identifiants préfixés
// `ride_reminder:` : toute autre notification programmée est ignorée. Idempotent : un plan déjà appliqué
// ne produit aucune opération.
export function diffReminders(
  planned: readonly PlannedReminder[],
  scheduled: readonly ScheduledReminder[]
): { cancel: string[]; schedule: PlannedReminder[] } {
  const mine = scheduled.filter((s) => isReminderIdentifier(s.identifier));
  const plannedIds = new Set(planned.map((p) => p.identifier));
  const cancel = [...new Set(mine.filter((s) => !plannedIds.has(s.identifier)).map((s) => s.identifier))];
  const existing = new Map(mine.map((s) => [s.identifier, s.fireAt]));
  const schedule = planned.filter((p) => {
    if (!existing.has(p.identifier)) return true;
    const at = existing.get(p.identifier);
    return at !== null && at !== undefined && Math.abs(at - p.fireAt) > REMINDER_DRIFT_MS;
  });
  return { cancel, schedule };
}

// Identifiants à annuler lors d'une déconnexion, d'une déconnexion forcée ou d'un compte non actif :
// tous les `ride_reminder:*`, rien d'autre.
export function allReminderIdentifiers(scheduled: readonly ScheduledReminder[]): string[] {
  return [...new Set(scheduled.map((s) => s.identifier).filter(isReminderIdentifier))];
}

// Après une erreur d'écoute de mes courses : lecture refusée (compte suspendu, accès retiré) -> liste vidée,
// donc tous les rappels sont retirés ; autre erreur (coupure réseau passagère) -> liste conservée et aucune
// resynchronisation, pour ne pas annuler à tort des rappels valides.
export function remindersAfterListenError<T>(current: readonly T[], error: unknown): { rides: readonly T[]; resync: boolean } {
  return isPermissionDenied(error) ? { rides: [], resync: true } : { rides: current, resync: false };
}

// Clé d'une notification déjà traitée au toucher : identifiant + date de remise. Un rappel reprogrammé
// garde son identifiant (`ride_reminder:{id}`) mais a une nouvelle date de remise, donc un nouveau toucher compte.
export function notificationHandledKey(identifier: string, deliveredAt: unknown): string {
  return `${identifier}@${typeof deliveredAt === "number" && Number.isFinite(deliveredAt) ? deliveredAt : ""}`;
}
