import { createDebouncer, type Timers } from "./requestGuard";

// Épingle sur la carte (mode « Choisir sur la carte ») : l'adresse n'est demandée au serveur (`reverse`) qu'à l'arrêt
// de la carte. Limite du serveur : 30 appels par minute et par compte (même plafond que `details`), soit un appel
// toutes les 2 s en continu : anti-rebond de 700 ms ET intervalle minimal de 2,1 s entre deux appels.

export const PIN_DEBOUNCE_MS = 700;
export const PIN_MIN_INTERVAL_MS = 2100;
/** Sous ce déplacement, la carte est considérée comme n'ayant pas bougé (pas de nouvel appel). */
export const PIN_MIN_MOVE_METERS = 15;

export function createPinSettler(opts: { debounceMs?: number; minIntervalMs?: number; now?: () => number; timers?: Timers } = {}) {
  const debounceMs = opts.debounceMs ?? PIN_DEBOUNCE_MS;
  const minIntervalMs = opts.minIntervalMs ?? PIN_MIN_INTERVAL_MS;
  const now = opts.now ?? Date.now;
  const timers = opts.timers;
  let last = Number.NEGATIVE_INFINITY;
  let debouncer = createDebouncer(debounceMs, timers);
  return {
    /** La carte bouge (glissement) : tout appel programmé est annulé, aucune requête pendant le geste. */
    moving(): void {
      debouncer.cancel();
    },
    /** La carte s'est arrêtée : `fn` part après l'anti-rebond, et pas avant l'intervalle minimal depuis le dernier appel. */
    settled(fn: () => void): void {
      const wait = Math.max(debounceMs, last + minIntervalMs - now());
      debouncer.cancel();
      debouncer = createDebouncer(wait, timers);
      debouncer.run(() => {
        last = now();
        fn();
      });
    },
    cancel(): void {
      debouncer.cancel();
    },
  };
}

/** Distance approchée en mètres (suffisante pour 15 m). */
export function distanceMeters(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const dLat = (b.latitude - a.latitude) * 111_320;
  const dLng = (b.longitude - a.longitude) * 111_320 * Math.cos(((a.latitude + b.latitude) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLng);
}

export type PinField = "depart" | "arrivee";
/** Paramètre de route `champ` : seule une valeur connue est acceptée (sinon destination). */
export const parsePinField = (v: unknown): PinField => (v === "depart" ? "depart" : "arrivee");

// Résultat de la carte lu par la recherche au retour (le point est dans le brouillon, jamais dans la route).
let pinned: PinField | null = null;
export const setPinned = (field: PinField | null): void => {
  pinned = field;
};
export function takePinned(): PinField | null {
  const field = pinned;
  pinned = null;
  return field;
}
