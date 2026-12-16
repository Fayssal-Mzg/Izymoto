// Dernière réservation confirmée, en mémoire seulement (lue par l'écran « Recherche d'un chauffeur »). Aucun
// paramètre de route : un lien ne peut pas en injecter.

let last: { reservationId: string } | null = null;

export const setLastBooking = (reservationId: string): void => {
  last = { reservationId };
};
export const getLastBooking = (): { reservationId: string } | null => last;
export const clearLastBooking = (): void => {
  last = null;
};
