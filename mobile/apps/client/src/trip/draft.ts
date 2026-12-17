import type { TripPoint } from "../api/types";
import { clampLater, defaultLater } from "./when";

// Brouillon du trajet en cours (départ, arrivée, moment) : mémoire de l'appli seulement, jamais stocké ni envoyé tel quel.
// Pas de paramètre de route : les écrans lisent le brouillon, ce qui évite d'injecter des adresses via un lien.

export type TripMode = "now" | "later";
/** `later` : heure murale de Paris (UTC fictif, voir when.ts), seulement utile quand `mode` vaut « later ». */
export type TripDraft = { depart: TripPoint | null; arrivee: TripPoint | null; mode: TripMode; later: Date | null };

const EMPTY: TripDraft = { depart: null, arrivee: null, mode: "now", later: null };

let draft: TripDraft = EMPTY;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

export const getDraft = (): TripDraft => draft;

export function setDraft(patch: Partial<TripDraft>): void {
  draft = { ...draft, ...patch };
  emit();
}

export function clearDraft(): void {
  draft = EMPTY;
  emit();
}

export function subscribeDraft(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const draftReady = (d: TripDraft): d is TripDraft & { depart: TripPoint; arrivee: TripPoint } => d.depart !== null && d.arrivee !== null;

/**
 * Moment présélectionné à l'ouverture de la proposition : celui choisi à l'accueil (« Plus tard » ramené dans les
 * bornes si l'heure est passée entre-temps), sinon « Maintenant » avec l'heure proposée par défaut.
 */
export function initialWhen(d: Pick<TripDraft, "mode" | "later">, now: Date): { mode: TripMode; later: Date } {
  if (d.mode === "later") return { mode: "later", later: d.later ? clampLater(d.later, now) : defaultLater(now) };
  return { mode: "now", later: defaultLater(now) };
}
