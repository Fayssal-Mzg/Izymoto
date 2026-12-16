// Annulation par le client (contrat §6, D-028) : aperçu des frais (`dryRun`) -> confirmation en une étape ->
// annulation. Les frais viennent du serveur ; l'appli renvoie seulement le montant affiché (`expectedFeeCents`) pour
// que le serveur refuse (`fee_changed`) si le calcul a changé entre-temps. Aucun calcul ici.

import { ClientApiError, GENERIC_ERROR, describeApiError } from "../api/errors";
import { formatCents } from "../trip/format";

export interface CancelQuote {
  cancellable: boolean;
  feeCents: number;
  message: string;
  freeUntil: string | null;
}

const fee = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : -1);

export function parseCancelQuote(raw: unknown): CancelQuote {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const feeCents = o ? fee(o.feeCents) : -1;
  if (!o || typeof o.cancellable !== "boolean" || feeCents < 0) throw new ClientApiError(0, "invalid_response", "Réponse inattendue.");
  return {
    cancellable: o.cancellable,
    feeCents,
    message: typeof o.message === "string" && o.message.length <= 200 ? o.message : "",
    freeUntil: typeof o.freeUntil === "string" ? o.freeUntil : null,
  };
}

export interface CancelResult {
  feeCents: number;
  paymentOutcome: string | null;
}

export function parseCancelResult(raw: unknown): CancelResult {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const feeCents = o ? fee(o.feeCents) : -1;
  if (!o || o.status !== "cancelled" || feeCents < 0) throw new ClientApiError(0, "invalid_response", "Réponse inattendue.");
  return { feeCents, paymentOutcome: typeof o.paymentOutcome === "string" ? o.paymentOutcome : null };
}

/** Texte de la confirmation : le message du serveur, sinon une phrase construite avec le montant du serveur. */
export function confirmText(quote: CancelQuote): string {
  if (quote.message) return quote.message;
  return quote.feeCents > 0 ? `Annuler maintenant vous coûtera ${formatCents(quote.feeCents)}.` : "Annulation gratuite.";
}

export const confirmLabel = (quote: CancelQuote): string => (quote.feeCents > 0 ? `Annuler (${formatCents(quote.feeCents)})` : "Annuler la course");

export type CancelFailure =
  /** Les frais ont changé : réafficher le nouveau montant et redemander la confirmation. */
  | { kind: "fee_changed"; quote: CancelQuote }
  /** Plus annulable (démarrée, terminée, déjà annulée) : message, puis relecture de la course. */
  | { kind: "not_cancellable"; message: string }
  /** Annulation impossible dans l'appli (paiement mixte ou déjà encaissé). */
  | { kind: "contact_support"; message: string }
  /** Course annulée mais paiement à régler : rappeler la même route (idempotente). */
  | { kind: "payment_retry"; message: string }
  | { kind: "error"; message: string };

export function classifyCancelError(error: unknown): CancelFailure {
  if (error instanceof ClientApiError) {
    if (error.code === "fee_changed" || error.code === "fee_confirmation_required") {
      const newFee = fee(error.extra.newFeeCents);
      if (newFee >= 0) {
        const message = typeof error.extra.message === "string" && error.extra.message.length <= 200 ? error.extra.message : "";
        return { kind: "fee_changed", quote: { cancellable: true, feeCents: newFee, message, freeUntil: null } };
      }
    }
    if (error.code === "not_cancellable") return { kind: "not_cancellable", message: error.message && error.message.length <= 200 ? error.message : "Cette course ne peut plus être annulée." };
    if (error.code === "contact_support") return { kind: "contact_support", message: "Cette course ne peut pas être annulée dans l'application. Contactez-nous." };
    if (error.code === "payment_provider_failed") return { kind: "payment_retry", message: "Votre course est annulée, mais le règlement n'a pas abouti. Réessayez dans un instant." };
    return { kind: "error", message: describeApiError(error) };
  }
  return { kind: "error", message: GENERIC_ERROR };
}

export type CancelState =
  | { step: "idle" }
  | { step: "loading" }
  | { step: "confirm"; quote: CancelQuote; note: string | null }
  | { step: "submitting"; quote: CancelQuote }
  | { step: "support"; message: string }
  | { step: "retry"; message: string; quote: CancelQuote }
  | { step: "error"; message: string };

export type CancelEvent =
  | { type: "open" }
  | { type: "quote"; quote: CancelQuote }
  | { type: "submit" }
  | { type: "failure"; failure: CancelFailure }
  /** Annulation réussie : la feuille se ferme, l'écran relit la course. */
  | { type: "done" }
  | { type: "close" };

export const CANCEL_IDLE: CancelState = { step: "idle" };

/** Machine d'états de la feuille d'annulation. Un second « open » ou « submit » pendant un chargement est ignoré (pas de double envoi). */
export function cancelReducer(state: CancelState, event: CancelEvent): CancelState {
  switch (event.type) {
    case "open":
      return state.step === "idle" || state.step === "error" || state.step === "support" ? { step: "loading" } : state;
    case "quote":
      if (state.step !== "loading") return state;
      return event.quote.cancellable
        ? { step: "confirm", quote: event.quote, note: null }
        : { step: "error", message: event.quote.message || "Cette course ne peut plus être annulée." };
    case "submit":
      return state.step === "confirm" || state.step === "retry" ? { step: "submitting", quote: state.quote } : state;
    case "failure": {
      if (state.step !== "loading" && state.step !== "submitting") return state;
      const f = event.failure;
      switch (f.kind) {
        case "fee_changed":
          return { step: "confirm", quote: f.quote, note: "Le montant a changé. Vérifiez-le avant de confirmer." };
        case "contact_support":
          return { step: "support", message: f.message };
        case "payment_retry":
          return state.step === "submitting" ? { step: "retry", message: f.message, quote: state.quote } : { step: "error", message: f.message };
        default:
          return { step: "error", message: f.message };
      }
    }
    case "done":
      return state.step === "submitting" ? CANCEL_IDLE : state;
    case "close":
      // On ne ferme pas une annulation en cours d'envoi.
      return state.step === "submitting" ? state : CANCEL_IDLE;
  }
}
