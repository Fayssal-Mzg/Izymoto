// Ouverture de la course depuis une notification (M4e). Fonctions pures. La notification ne fait que DÉSIGNER une
// course : l'écran la relit auprès du serveur (404 si elle n'est pas au compte) et ne déclenche aucune action.

import { isRideId } from "./ride";

const CLIENT_EVENTS = new Set(["ride_accepted", "ride_en_route", "ride_arrived", "ride_started", "ride_completed", "ride_cancelled", "payment_action_required"]);

export const courseHref = (id: string): string => `/course?id=${id}`;

/** Chemin interne de la course visée par une notification client, ou null (type inconnu, identifiant douteux). */
export function courseHrefFromNotification(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { type, bookingId } = data as { type?: unknown; bookingId?: unknown };
  if (typeof type !== "string" || !CLIENT_EVENTS.has(type) || !isRideId(bookingId)) return null;
  return courseHref(bookingId);
}

export const receiptHref = (id: string): string => `/recu?id=${id}`;
export const detailHref = (id: string): string => `/detail-course?id=${id}`;
