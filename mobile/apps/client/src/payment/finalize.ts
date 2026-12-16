// Finalisation et reprise (M4d) : logique pure. `finalize` crée la réservation côté serveur si le paiement est
// autorisé ; il est idempotent (le webhook Stripe fait la même chose si l'appli est fermée avant).

import { ClientApiError } from "../api/errors";
import type { OrderFinalized } from "../api/types";
import { isOrderId } from "./checkout";

export type FinalizeResult =
  | { kind: "done"; reservationId: string; bookingId: string }
  /** Rien à finaliser (aucune commande en attente). */
  | { kind: "none" }
  /** Échec provisoire : l'identifiant reste mémorisé, on peut réessayer. */
  | { kind: "retry"; message: string }
  /** Échec définitif : l'identifiant est effacé ; `message` est null quand il n'y a rien à dire au client. */
  | { kind: "dropped"; message: string | null };

export interface FinalizeDeps {
  readPending(): Promise<string | null>;
  clearPending(): Promise<void>;
  finalize(orderId: string): Promise<OrderFinalized>;
}

export const RETRY_MESSAGE = "Confirmation en cours. Vérifiez votre connexion puis réessayez.";

/**
 * `afterPayment` : le client vient de payer, un `payment_not_authorized` peut n'être qu'un retard de Stripe -> réessayer.
 * `resume` : relance au lancement de l'appli -> une commande jamais autorisée est simplement abandonnée.
 */
export type FinalizeMode = "afterPayment" | "resume";

export function classifyFinalizeError(error: unknown, mode: FinalizeMode): FinalizeResult {
  if (error instanceof ClientApiError) {
    switch (error.code) {
      case "order_not_found":
        return { kind: "dropped", message: null };
      case "payment_not_authorized":
        return mode === "afterPayment" ? { kind: "retry", message: RETRY_MESSAGE } : { kind: "dropped", message: null };
      case "payment_rejected":
        return { kind: "dropped", message: "Votre paiement a été refusé. Aucune somme n'a été débitée." };
      case "date_in_past":
        return { kind: "dropped", message: "Le départ demandé est déjà passé. L'empreinte de votre carte a été libérée." };
      case "order_inconsistent":
        return { kind: "dropped", message: "Cette commande n'a pas pu être confirmée. Contactez-nous depuis l'aide." };
      case "in_progress":
      case "unauthenticated":
      case "rate_limited":
      case "network":
      case "timeout":
      case "server_error":
      case "invalid_response":
        return { kind: "retry", message: RETRY_MESSAGE };
    }
    if (error.status === 429 || error.status >= 500 || error.status === 0) return { kind: "retry", message: RETRY_MESSAGE };
    // 403 / 404 sans code connu (pare-feu, déploiement en cours) : jamais définitif. Après un paiement, tout code
    // inconnu garde l'identifiant (seuls les refus définitifs listés ci-dessus l'effacent).
    if (error.status === 403 || error.status === 404 || mode === "afterPayment") return { kind: "retry", message: RETRY_MESSAGE };
    return { kind: "dropped", message: null };
  }
  return { kind: "retry", message: RETRY_MESSAGE };
}

export async function finalizePending(deps: FinalizeDeps, mode: FinalizeMode): Promise<FinalizeResult> {
  const orderId = await deps.readPending().catch(() => null);
  if (!isOrderId(orderId)) return { kind: "none" };
  try {
    const done = await deps.finalize(orderId);
    await deps.clearPending().catch(() => undefined);
    return { kind: "done", reservationId: done.reservationId, bookingId: done.bookingId };
  } catch (error) {
    const result = classifyFinalizeError(error, mode);
    if (result.kind === "dropped") await deps.clearPending().catch(() => undefined);
    return result;
  }
}
