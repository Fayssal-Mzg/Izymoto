import { ClientApiError } from "../api/errors";

// Départ depuis la position : le serveur (géocodage inverse) est la voie normale ; le géocodeur du téléphone n'est
// qu'un repli quand le service d'adresses du serveur est indisponible (`maps_unavailable`). Toute autre erreur
// (hors Île-de-France, adresse introuvable, limite de débit, réseau...) : le client saisit son départ.
export function shouldUseDeviceGeocoder(error: unknown): boolean {
  return error instanceof ClientApiError && error.code === "maps_unavailable";
}
