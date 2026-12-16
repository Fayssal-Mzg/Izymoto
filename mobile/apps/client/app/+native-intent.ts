import { handleURLCallback } from "@stripe/stripe-react-native";
import { parseClientDeepLink } from "../src/deepLinks";
import { setPendingPath } from "../src/pending";
import { linkHostsFor } from "../src/ride/share";
import { isStripeRedirect } from "../src/payment/stripeRedirect";

// Tout lien système (schéma izymoto-client:// ou izymoto-client-staging://, ou lien universel https://<serveur>/t/{jeton}
// depuis M4e) passe par la liste blanche de l'appli
// Client : chemin inconnu ou suspect -> accueil. Le lien ne fait que désigner un écran.
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string | null {
  // Retour de l'authentification 3-D Secure (<schéma>://stripe-redirect) : remis au SDK Stripe, puis AUCUNE navigation
  // (l'écran courant, la proposition avec sa feuille de paiement, reste en place). Expo Router transmet à cette
  // fonction toutes les URL reçues, appli fermée (initial) comme ouverte : aucun autre relais n'est nécessaire.
  if (isStripeRedirect(path)) {
    void handleURLCallback(path).catch(() => undefined);
    return null;
  }
  try {
    const target = parseClientDeepLink(path, { hosts: linkHostsFor(process.env.EXPO_PUBLIC_API_BASE_URL) });
    setPendingPath(target);
    return target;
  } catch {
    return "/";
  }
}
