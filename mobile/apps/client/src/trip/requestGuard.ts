// Briques pures des hooks de recherche et de devis (testées sans bibliothèque de rendu) :
// - garde « dernière requête gagne » : une réponse arrivée après une requête plus récente est ignorée ;
// - anti-rebond : seule la dernière exécution programmée a lieu, annulable.

export function createLatestGuard() {
  let current = 0;
  return {
    /** Nouvelle requête : renvoie son identifiant et périme les précédentes. */
    next: (): number => ++current,
    /** La réponse portant cet identifiant est-elle encore attendue ? */
    isCurrent: (id: number): boolean => id === current,
    /** Périme toute requête en cours (changement de saisie, démontage). */
    invalidate: (): void => {
      current++;
    },
  };
}

export type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

const defaultTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export function createDebouncer(ms: number, timers: Timers = defaultTimers) {
  let handle: unknown = null;
  const cancel = () => {
    if (handle !== null) timers.clear(handle);
    handle = null;
  };
  return {
    /** Programme `fn` ; remplace toute exécution déjà programmée. */
    run(fn: () => void): void {
      cancel();
      handle = timers.set(() => {
        handle = null;
        fn();
      }, ms);
    },
    cancel,
  };
}
