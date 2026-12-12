import { Alert, View } from "react-native";
import { useSession } from "../src/session";
import { Body, Button, Loading, Screen, Title } from "../src/ui";

// Chargement de la session ; en cas d'échec de lecture du profil : réessayer ou se déconnecter.
export default function LoadingScreen() {
  const { session, refresh, signOut } = useSession();
  if (session.status !== "error") return <Loading />;
  const confirmSignOut = () =>
    Alert.alert(
      "Se déconnecter",
      "Les notifications de cet appareil ne seront pas désactivées côté serveur : des notifications peuvent continuer d'arriver jusqu'à la prochaine connexion à l'appli (elles ne s'affichent plus tant que personne n'est connecté).",
      [
        { text: "Annuler", style: "cancel" },
        { text: "Se déconnecter", style: "destructive", onPress: () => void signOut(true) },
      ]
    );
  return (
    <Screen>
      <Title>Connexion impossible</Title>
      <Body>{session.message}</Body>
      <View style={{ gap: 12 }}>
        <Button label="Réessayer" onPress={() => void refresh()} />
        <Button label="Se déconnecter" variant="secondary" onPress={confirmSignOut} />
      </View>
    </Screen>
  );
}
