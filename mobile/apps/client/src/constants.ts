// Clé locale : l'utilisateur a repoussé l'écran d'explication des notifications (par compte).
export const PUSH_INTRO_KEY = "izymoto.client.push.intro.dismissed.";

// Clé locale : écran de bienvenue déjà vu (appareil, pas compte : il précède la connexion).
export const WELCOME_SEEN_KEY = "izymoto.client.welcome.seen";

// Réenregistrement de l'appareil au retour au premier plan : au plus une fois par intervalle.
export const PUSH_RESYNC_MIN_GAP_MS = 30_000;

// Aide : coordonnées d'Izymoto.
export const SUPPORT_PHONE_DISPLAY = "+33 6 49 50 25 25";
export const SUPPORT_PHONE_TEL = "+33649502525";
export const SUPPORT_EMAIL = "contact@izymoto.com";

// Clé locale : écran d'explication de la position déjà vu (appareil). Ne mémorise jamais d'autorisation :
// l'état réel vient toujours du système.
export const LOCATION_INTRO_KEY = "izymoto.client.location.intro.seen";

// Clé locale (par compte) : identifiant de la commande dont le paiement est en cours ; sert à relancer `finalize`
// si l'appli est fermée entre la confirmation du paiement et la création de la réservation. Rien d'autre n'est stocké.
export const PENDING_ORDER_KEY = "izymoto.client.pending-order.";
