import { useRouter } from "expo-router";
import { View } from "react-native";
import { Body, Button, Screen, Title } from "../src/ui";

// Accueil de l'appli Chauffeur en M1 : les courses arrivent au lot M3.
export default function Home() {
  const router = useRouter();
  return (
    <Screen>
      <Title>Bonjour</Title>
      <Body>Vos courses arrivent bientôt dans l'appli.</Body>
      <Body muted>
        En attendant, continuez à utiliser izymoto.com/chauffeur. Activez les notifications pour être prévenu dès qu'une course est disponible.
      </Body>
      <View style={{ gap: 12 }}>
        <Button label="Mon profil" variant="secondary" onPress={() => router.push("/profil")} />
      </View>
    </Screen>
  );
}
