import { isImpreciseFix, isPermissionDenied, shouldSend, toLocationDoc, type LocationDoc, type RawFix, type SentState } from "@izymoto/shared";

// Écriture de la position (lot M3b) : cadence, une écriture en vol, gestion des refus. Aucune dépendance
// native (écriture, horloge, minuteur injectés) pour être testée sous Vitest ; `task.ts` la branche sur Firestore.

// Une écriture lancée depuis plus longtemps (hors ligne : Firestore la garde en file) ne bloque plus les suivantes ;
// sa réponse tardive est ignorée.
export const WRITE_TIMEOUT_MS = 10_000;
// Refus consécutifs tolérés quand le contrôleur croit encore la course suivie (saut du relevé, sans arrêt).
export const MAX_CONSECUTIVE_DENIALS = 3;
// Relevés imprécis consécutifs avant de prévenir le chauffeur.
export const IMPRECISE_AFTER = 3;

export type Quality = "ok" | "imprecise";

export interface WriterDeps {
  write(bookingId: string, doc: LocationDoc): Promise<void>;
  now(): number;
  setTimer(fn: () => void, ms: number): () => void;
  // Le contrôleur confirme-t-il que la course est encore suivie ?
  isTracked(bookingId: string): boolean;
  // Arrêt demandé par l'écrivain (refus des règles confirmé).
  onDenied(bookingId: string): void | Promise<void>;
  onQuality(quality: Quality): void;
}

export class LocationWriter {
  private ctx: { bookingId: string; uid: string } | null = null;
  private last: SentState | null = null;
  private inFlight = false;
  private seq = 0;
  private denials = 0;
  private imprecise = 0;
  private quality: Quality = "ok";

  constructor(private readonly deps: WriterDeps) {}

  setContext(ctx: { bookingId: string; uid: string } | null) {
    this.ctx = ctx;
    this.last = null;
    this.inFlight = false;
    this.seq++;
    this.denials = 0;
    this.imprecise = 0;
    this.setQuality("ok");
  }

  get context() {
    return this.ctx;
  }

  private setQuality(q: Quality) {
    if (q === this.quality) return;
    this.quality = q;
    this.deps.onQuality(q);
  }

  async handle(fix: RawFix): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = this.deps.now();
    const doc = toLocationDoc(fix, ctx.uid, now);
    if (!doc) {
      if (isImpreciseFix(fix, now)) {
        this.imprecise++;
        if (this.imprecise >= IMPRECISE_AFTER) this.setQuality("imprecise");
      }
      return;
    }
    this.imprecise = 0;
    this.setQuality("ok");
    if (this.inFlight || !shouldSend(this.last, doc, now)) return;

    this.inFlight = true;
    const seq = ++this.seq;
    let timedOut = false;
    this.last = { lat: doc.lat, lng: doc.lng, heading: doc.heading, at: now };
    const cancel = this.deps.setTimer(() => {
      timedOut = true;
      if (this.seq === seq) this.inFlight = false;
    }, WRITE_TIMEOUT_MS);
    try {
      await this.deps.write(ctx.bookingId, doc);
      // Cadence mesurée depuis la CONFIRMATION : le serveur impose 2 s entre deux écritures, jamais moins de 4 s ici.
      if (!timedOut && this.ctx === ctx) {
        this.last = { lat: doc.lat, lng: doc.lng, heading: doc.heading, at: this.deps.now() };
        this.denials = 0;
      }
    } catch (error) {
      if (timedOut || this.ctx !== ctx) return; // réponse tardive : ignorée
      if (isPermissionDenied(error)) {
        // Course finie, libérée, annulée, compte suspendu : le contrôleur le confirme par l'écoute des courses.
        // Sinon (cadence, relevé refusé ponctuellement) : on saute ce relevé ; trop de refus de suite : arrêt.
        this.denials++;
        if (!this.deps.isTracked(ctx.bookingId) || this.denials >= MAX_CONSECUTIVE_DENIALS) await this.deps.onDenied(ctx.bookingId);
      } else {
        console.warn("Position : écriture impossible", error);
      }
    } finally {
      cancel();
      if (!timedOut && this.seq === seq) this.inFlight = false;
    }
  }
}

// Verrou de déconnexion : tant qu'il est posé, aucun partage ne peut (re)démarrer.
let locked = false;
export const setLocationLocked = (value: boolean) => {
  locked = value;
};
export const isLocationLocked = () => locked;
