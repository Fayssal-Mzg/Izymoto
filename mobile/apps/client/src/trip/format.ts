// Mise en forme des valeurs renvoyées par le serveur (jamais de calcul de prix ici).

/** 7600 -> « 76,00 € » (centimes entiers). */
export function formatCents(cents: number): string {
  const euros = Math.trunc(cents / 100);
  const rest = String(Math.abs(cents % 100)).padStart(2, "0");
  return `${euros.toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f")},${rest}\u00a0€`;
}

/** 1380 s -> « 23 min » ; au-delà d'une heure « 1 h 05 ». */
export function formatDuration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
}

/** 17850 m -> « 17,9 km ». */
export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1).replace(".", ",")} km`;
}
