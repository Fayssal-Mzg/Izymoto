// Sondage de la course (contrat §6 : repli par sondage 5 s). Une seule requête en vol à la fois, le prochain appel
// n'est planifié qu'après la fin du précédent ; erreur provisoire -> attente rallongée (jusqu'à 30 s) ; erreur
// définitive (404, session) ou état terminal -> arrêt. `stop()` invalide toute réponse encore en route.

import { ClientApiError } from "../api/errors";

export const POLL_INTERVAL_MS = 5_000;
export const POLL_MAX_BACKOFF_MS = 30_000;
/** Réponses illisibles consécutives (statut inconnu d'une version plus récente du serveur…) après lesquelles on arrête. */
export const MAX_INVALID_READS = 3;

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export interface PollerOptions<T> {
  fetch(): Promise<T>;
  onData(value: T): void;
  /** Erreur provisoire (réseau, 5xx) : l'écran garde la dernière lecture. */
  onError(error: unknown, fatal: boolean): void;
  /** Vrai quand plus aucune lecture n'est utile (course terminée ou annulée). */
  isDone(value: T): boolean;
  intervalMs?: number;
  timers?: Timers;
}

/** Erreur après laquelle réessayer ne sert à rien. */
export function isFatalPollError(error: unknown): boolean {
  if (!(error instanceof ClientApiError)) return false;
  return error.status === 404 || error.status === 401 || error.status === 403 || error.code === "unauthenticated" || error.code === "not_client";
}

export function nextDelay(intervalMs: number, failures: number): number {
  if (failures <= 0) return intervalMs;
  return Math.min(POLL_MAX_BACKOFF_MS, intervalMs * 2 ** Math.min(failures, 5));
}

export function createPoller<T>(options: PollerOptions<T>) {
  const timers = options.timers ?? realTimers;
  const interval = options.intervalMs ?? POLL_INTERVAL_MS;
  let generation = 0;
  let running = false;
  let inFlight = false;
  let handle: unknown = null;
  let failures = 0;
  let invalidReads = 0;

  const schedule = (gen: number, ms: number) => {
    if (handle !== null) timers.clear(handle);
    handle = timers.set(() => void tick(gen), ms);
  };

  async function tick(gen: number): Promise<void> {
    // Une lecture lancée à la main ne doit pas laisser derrière elle l'échéance déjà planifiée (double cadence).
    if (handle !== null) timers.clear(handle);
    handle = null;
    if (!running || gen !== generation || inFlight) return;
    inFlight = true;
    try {
      const value = await options.fetch();
      if (gen !== generation) return;
      failures = 0;
      invalidReads = 0;
      options.onData(value);
      if (options.isDone(value)) {
        running = false;
        return;
      }
    } catch (error) {
      if (gen !== generation) return;
      invalidReads = error instanceof ClientApiError && error.code === "invalid_response" ? invalidReads + 1 : 0;
      const fatal = isFatalPollError(error) || invalidReads >= MAX_INVALID_READS;
      options.onError(error, fatal);
      if (fatal) {
        running = false;
        return;
      }
      failures += 1;
    } finally {
      if (gen === generation) inFlight = false;
    }
    if (running && gen === generation) schedule(gen, nextDelay(interval, failures));
  }

  return {
    /** Démarre (ou reprend) : première lecture immédiate. */
    start(): void {
      if (running) return;
      running = true;
      failures = 0;
      invalidReads = 0;
      generation += 1;
      inFlight = false;
      void tick(generation);
    },
    /** Arrête et ignore toute réponse en vol (écran quitté, appli en arrière-plan). */
    stop(): void {
      running = false;
      generation += 1;
      inFlight = false;
      if (handle !== null) timers.clear(handle);
      handle = null;
    },
    /** Lecture immédiate (notification reçue, retour de l'annulation) ; sans effet si arrêté ou déjà en cours. */
    refreshNow(): void {
      if (!running || inFlight) return;
      void tick(generation);
    },
    isRunning: () => running,
  };
}
