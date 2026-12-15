import { Body, Screen, Title } from "../src/ui";
import { AccountActions } from "../src/AccountActions";
import { SUPPORT_EMAIL } from "../src/constants";
import { useSession } from "../src/session";

// Compte chauffeur ou administrateur (D-003) : il n'utilise pas l'appli Client. Aucune écriture, aucune
// suppression de compte possible ici : information et déconnexion seulement.
export default function NonClient() {
  const { session } = useSession();
  const gate = session.status === "ready" ? session.gate : null;
  const reason = gate?.kind === "not-client" ? gate.reason : "other";
  const email = session.status === "ready" ? session.user.email : null;
  return (
    <Screen>
      <Title>Ce compte n'est pas un compte client</Title>
      <Body>
        {email ? `Le compte ${email}` : "Ce compte"}{" "}
        {reason === "driver"
          ? "est un compte chauffeur : utilisez l'application Izymoto Chauffeur pour accepter des courses."
          : reason === "admin"
            ? "est un compte administrateur : l'administration se fait depuis izymoto.com."
            : "ne peut pas être utilisé dans l'application Izymoto."}
      </Body>
      <Body muted>Pour réserver une course, connectez-vous avec un compte client, ou contactez-nous : {SUPPORT_EMAIL}.</Body>
      <AccountActions allowDelete={false} />
    </Screen>
  );
}
