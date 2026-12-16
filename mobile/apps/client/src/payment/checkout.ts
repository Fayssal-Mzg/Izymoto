// Parcours « Commander » (M4d) : logique pure, sans React ni Stripe (testée sous Vitest). Le serveur reste la source
// de vérité : l'appli n'envoie que le devis et le prix AFFICHÉ (`expectedTotalCents`), le serveur recalcule et refuse
// (409 price_changed) si le prix a bougé. Aucun montant, aucun statut de course n'est calculé ici.

import { ClientApiError, describeApiError } from "../api/errors";
import type { OrderStarted } from "../api/types";

export const CARD_FAILED_MESSAGE = "Le paiement n'a pas abouti. Vérifiez votre carte ou essayez-en une autre.";
export const SHEET_UNAVAILABLE_MESSAGE = "Le paiement est indisponible pour le moment. Réessayez dans un instant.";

export interface CheckoutInput {
  quoteId: string;
  note?: string;
  luggage?: number;
  /** Prix affiché au client (donné par le serveur). */
  expectedTotalCents: number;
}

/** Paramètres de la PaymentSheet de Stripe (sous-ensemble utilisé). */
interface SheetCommon {
  merchantDisplayName: string;
  customerId: string;
  customerEphemeralKeySecret: string;
  allowsDelayedPaymentMethods: false;
  returnURL: string;
  googlePay: { merchantCountryCode: "FR"; currencyCode: "EUR"; testEnv: boolean };
}
export type SheetParams = SheetCommon & ({ paymentIntentClientSecret: string } | { setupIntentClientSecret: string });

/** Issue de la feuille de paiement, déjà ramenée à trois cas par l'adaptateur Stripe. */
export type SheetOutcome = { status: "success" } | { status: "canceled" } | { status: "failed" };

export type CheckoutResult =
  /** Paiement autorisé : il reste à finaliser la commande (écran de paiement). */
  | { kind: "paid"; orderId: string }
  | { kind: "canceled" }
  | { kind: "card_failed"; message: string }
  /** Le prix du serveur a changé : refaire le devis, réafficher le prix, nouvel accord du client. */
  | { kind: "price_changed"; newTotalCents: number | null }
  /** Devis expiré, déjà utilisé ou introuvable : refaire le devis. */
  | { kind: "quote_stale" }
  | { kind: "phone_not_verified" }
  | { kind: "invalid_address" }
  | { kind: "error"; message: string };

export interface CheckoutDeps {
  order(input: CheckoutInput): Promise<OrderStarted>;
  initSheet(params: SheetParams): Promise<{ ok: boolean }>;
  presentSheet(): Promise<SheetOutcome>;
  savePending(orderId: string): Promise<void>;
  clearPending(): Promise<void>;
}

export interface SheetContext {
  /** Schéma de l'appli (3-D Secure). */
  returnURL: string;
  /** Google Pay en mode test hors production. */
  testEnv: boolean;
}

/** Paramètres de la PaymentSheet pour une commande (carte enregistrée réutilisable : Customer + clé éphémère). */
export function buildSheetParams(order: OrderStarted, context: SheetContext): SheetParams | null {
  if (!order.payment) return null;
  const common: SheetCommon = {
    merchantDisplayName: "Izymoto",
    customerId: order.payment.customerId,
    customerEphemeralKeySecret: order.payment.ephemeralKeySecret,
    allowsDelayedPaymentMethods: false,
    returnURL: context.returnURL,
    googlePay: { merchantCountryCode: "FR", currencyCode: "EUR", testEnv: context.testEnv },
  };
  return order.intentType === "setup" ? { ...common, setupIntentClientSecret: order.payment.clientSecret } : { ...common, paymentIntentClientSecret: order.payment.clientSecret };
}

const ORDER_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
export const isOrderId = (v: unknown): v is string => typeof v === "string" && ORDER_ID_RE.test(v);

/** Erreur du serveur sur `POST /orders` -> action. `already_authorized` renvoie l'identifiant de commande : on finalise. */
export function classifyOrderError(error: unknown): CheckoutResult {
  if (error instanceof ClientApiError) {
    switch (error.code) {
      case "price_changed": {
        const n = error.extra.newTotalCents;
        return { kind: "price_changed", newTotalCents: typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null };
      }
      case "quote_expired":
      case "quote_used":
      case "quote_not_found":
        return { kind: "quote_stale" };
      case "already_authorized":
        return isOrderId(error.extra.orderId) ? { kind: "paid", orderId: error.extra.orderId } : { kind: "error", message: describeApiError(error) };
      case "phone_not_verified":
        return { kind: "phone_not_verified" };
      case "invalid_address":
        return { kind: "invalid_address" };
    }
  }
  return { kind: "error", message: describeApiError(error) };
}

/**
 * Commande -> PaymentSheet. Ne finalise pas : `paid` envoie vers l'écran de paiement, qui finalise (même chemin
 * que la reprise après fermeture de l'appli). L'identifiant de commande est mémorisé AVANT l'ouverture de la
 * feuille ; il est effacé si le client annule ou si la commande échoue avant toute saisie.
 */
export async function runCheckout(deps: CheckoutDeps, input: CheckoutInput, context: SheetContext): Promise<CheckoutResult> {
  let order: OrderStarted;
  try {
    order = await deps.order(input);
  } catch (error) {
    const result = classifyOrderError(error);
    // Paiement déjà autorisé (commande reprise) : on finalise la commande existante, comme après une saisie de carte.
    if (result.kind === "paid") await deps.savePending(result.orderId).catch(() => undefined);
    return result;
  }
  const params = buildSheetParams(order, context);
  if (!params || !isOrderId(order.orderId)) return { kind: "error", message: describeApiError(new ClientApiError(0, "invalid_response", "")) };
  await deps.savePending(order.orderId).catch(() => undefined);
  let init: { ok: boolean };
  try {
    init = await deps.initSheet(params);
  } catch {
    init = { ok: false };
  }
  if (!init.ok) {
    await deps.clearPending().catch(() => undefined);
    return { kind: "error", message: SHEET_UNAVAILABLE_MESSAGE };
  }
  let outcome: SheetOutcome;
  try {
    outcome = await deps.presentSheet();
  } catch {
    outcome = { status: "failed" };
  }
  if (outcome.status === "success") return { kind: "paid", orderId: order.orderId };
  if (outcome.status === "canceled") {
    await deps.clearPending().catch(() => undefined);
    return { kind: "canceled" };
  }
  // Échec de carte : l'identifiant reste mémorisé (si le paiement avait malgré tout été autorisé, la finalisation au
  // prochain lancement ou le webhook du serveur crée la réservation ; sinon `finalize` refuse et l'identifiant est effacé).
  return { kind: "card_failed", message: CARD_FAILED_MESSAGE };
}

/** Un seul parcours à la fois (double appui) : le second appel est ignoré (renvoie `null`). Synchrone, avant tout état React. */
export function createSingleFlight() {
  let busy = false;
  return {
    get busy() {
      return busy;
    },
    async run<T>(task: () => Promise<T>): Promise<T | null> {
      if (busy) return null;
      busy = true;
      try {
        return await task();
      } finally {
        busy = false;
      }
    },
  };
}
