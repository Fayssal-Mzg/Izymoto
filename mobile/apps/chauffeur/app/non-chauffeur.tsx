import { Linking } from "react-native";
import { Body, Button, Screen, Title } from "../src/ui";
import { AccountActions } from "../src/AccountActions";
import { useSession } from "../src/session";

const SIGNUP_URL = "https://izymoto.com/chauffeur/inscription";

// Compte connecté sans profil chauffeur : l'appli ne crée aucun profil (D-018).
export default function NonChauffeur() {
  const { session } = useSession();
  const email = session.status === "ready" ? session.user.email : null;
  return (
    <Screen>
      <Title>Ce compte n'est pas un compte chauffeur</Title>
      <Body>
        {email ? `Le compte ${email} n'est pas rattaché à un profil chauffeur.` : "Ce compte n'est pas rattaché à un profil chauffeur."}{" "}
        Pour devenir chauffeur Izymoto, faites votre demande d'inscription sur le site.
      </Body>
      <Button label="S'inscrire comme chauffeur" onPress={() => void Linking.openURL(SIGNUP_URL)} />
      <AccountActions />
    </Screen>
  );
}
