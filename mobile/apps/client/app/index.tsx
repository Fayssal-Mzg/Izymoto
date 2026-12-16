import { Linking, View } from "react-native";
import { useRouter } from "expo-router";
import { apiBaseUrlRaw } from "@izymoto/shared";
import { siteUrl } from "../src/links";
import { useSession } from "../src/session";
import { Body, Button, Card, Heading, Loading, Screen, Title } from "../src/ui";

// Accueil provisoire (M4b1) : la commande dans l'appli arrive avec le lot M4c. En attendant, la réservation
// se fait sur le site ; l'appli ne calcule ni prix ni statut.
export default function Home() {
  const router = useRouter();
  const { session } = useSession();
  if (session.status !== "ready" || session.gate.kind !== "active") return <Loading />;
  const reserveUrl = siteUrl(apiBaseUrlRaw, "/reserver");
  const firstName = session.gate.displayName.split(" ")[0] ?? "";
  return (
    <Screen>
      <Title>{firstName ? `Bonjour ${firstName}` : "Bonjour"}</Title>
      <Card>
        <Heading>La commande dans l'appli arrive bientôt</Heading>
        <Body>En attendant, réservez votre moto premium grand tourisme sur notre site : votre compte est le même.</Body>
      </Card>
      <View style={{ gap: 12 }}>
        <Button label="Réserver sur izymoto.com" disabled={!reserveUrl} onPress={() => reserveUrl && void Linking.openURL(reserveUrl)} />
        <Button label="Compte" variant="secondary" onPress={() => router.push("/compte")} />
        <Button label="Aide" variant="secondary" onPress={() => router.push("/aide")} />
      </View>
    </Screen>
  );
}
