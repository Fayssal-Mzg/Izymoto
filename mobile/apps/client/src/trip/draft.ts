import type { TripPoint } from "../api/types";

// Brouillon du trajet en cours (départ, arrivée) : mémoire de l'appli seulement, jamais stocké ni envoyé tel quel.
// Pas de paramètre de route : les écrans lisent le brouillon, ce qui évite d'injecter des adresses via un lien.

export type TripDraft = { depart: TripPoint | null; arrivee: TripPoint | null };

let draft: TripDraft = { depart: null, arrivee: null };
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

export const getDraft = (): TripDraft => draft;

export function setDraft(patch: Partial<TripDraft>): void {
  draft = { ...draft, ...patch };
  emit();
}

export function clearDraft(): void {
  draft = { depart: null, arrivee: null };
  emit();
}

export function subscribeDraft(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const draftReady = (d: TripDraft): d is { depart: TripPoint; arrivee: TripPoint } => d.depart !== null && d.arrivee !== null;
