import { useCallback, useState } from "react";
import * as Linking from "expo-linking";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { initPaymentSheet, presentPaymentSheet, PaymentSheetError } from "@stripe/stripe-react-native";
import { getFirebaseAuth } from "@izymoto/shared";
import { clientApi } from "../api/instance";
import { colors } from "../theme";
import { SHEET_UNAVAILABLE_MESSAGE, createSingleFlight, runCheckout, type CheckoutDeps, type CheckoutInput, type CheckoutResult } from "./checkout";
import { createPendingOrderStore } from "./pendingOrder";
import { STRIPE_PUBLISHABLE_KEY } from "./stripeConfig";

// Un seul parcours « Commander » à la fois dans toute l'appli (double appui, deux écrans).
const flight = createSingleFlight();

/** Magasin de la commande en attente pour le compte connecté (null si personne n'est connecté). */
export function pendingStoreForCurrentUser() {
  const uid = getFirebaseAuth().currentUser?.uid;
  return uid ? createPendingOrderStore(AsyncStorage, uid, () => getFirebaseAuth().currentUser?.uid === uid) : null;
}

// Commande -> PaymentSheet. Rend le résultat à l'écran (qui décide quoi afficher) ; `null` = un parcours était déjà en cours.
export function useCheckout() {
  const [busy, setBusy] = useState(false);

  const start = useCallback(async (input: CheckoutInput): Promise<CheckoutResult | null> => {
    const variant = (Constants.expoConfig?.extra as { appVariant?: string } | undefined)?.appVariant;
    const result = await flight.run(async (): Promise<CheckoutResult> => {
      setBusy(true);
      try {
        if (!STRIPE_PUBLISHABLE_KEY) return { kind: "error", message: SHEET_UNAVAILABLE_MESSAGE };
        const pending = pendingStoreForCurrentUser();
        if (!pending) return { kind: "error", message: "Votre session a expiré. Reconnectez-vous." };
        const deps: CheckoutDeps = {
          order: (i) => clientApi.order(i),
          initSheet: async (params) => {
            const { error } = await initPaymentSheet({
              ...params,
              // Charte Izymoto sur la feuille (bouton principal vert foncé).
              appearance: { colors: { primary: colors.navy } },
            });
            return { ok: !error };
          },
          presentSheet: async () => {
            const { error } = await presentPaymentSheet();
            if (!error) return { status: "success" };
            return error.code === PaymentSheetError.Canceled ? { status: "canceled" } : { status: "failed" };
          },
          savePending: (id) => pending.save(id),
          clearPending: () => pending.clear(),
        };
        return await runCheckout(deps, input, {
          returnURL: Linking.createURL("stripe-redirect"),
          // Google Pay : environnement de test partout sauf dans la variante de production.
          testEnv: variant !== "prod",
        });
      } finally {
        setBusy(false);
      }
    });
    return result;
  }, []);

  return { start, busy };
}
