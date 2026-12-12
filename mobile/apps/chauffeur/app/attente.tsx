import { Body, Button, Screen, Title } from "../src/ui";
import { AccountActions } from "../src/AccountActions";
import { useSession } from "../src/session";

// Compte chauffeur en attente de validation (ou refusé / suspendu) : aucun accès aux courses.
export default function Attente() {
  const { session, refresh } = useSession();
  const gate = session.status === "ready" ? session.gate : null;
  const pending = gate?.kind === "pending";
  return (
    <Screen>
      <Title>{pending ? "Votre dossier est en cours de validation" : "Votre compte n'est pas actif"}</Title>
      <Body>
        {pending
          ? "Notre équipe vérifie vos informations. Vous recevrez un e-mail dès que votre compte sera validé ; vous pourrez alors accéder aux courses."
          : "Votre compte chauffeur n'est pas actif pour le moment. Contactez-nous à contact@izymoto.com pour en savoir plus."}
      </Body>
      <Button label="Actualiser" variant="secondary" onPress={() => void refresh()} />
      <AccountActions />
    </Screen>
  );
}
