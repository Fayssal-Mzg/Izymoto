import { ComingSoon } from "../src/components/ComingSoon";

// Paiement : branché au lot M4d (PaymentSheet Stripe). Aucune réservation n'existe à ce stade (le serveur la crée
// à la finalisation, après autorisation du paiement).
export default function Paiement() {
  return <ComingSoon title="Paiement" />;
}
