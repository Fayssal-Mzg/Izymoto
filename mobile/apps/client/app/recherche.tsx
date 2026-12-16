import { View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { findShortcut } from "../src/home/shortcuts";
import { Body, Card, Field, Heading, Screen, Title } from "../src/ui";

// Recherche d'adresse : squelette (M4c-0). Aucune saisie n'est envoyée nulle part ; la recherche par le serveur
// (Places, clé côté serveur) arrive avec le lot M4c. Le paramètre `raccourci` n'est qu'un identifiant de la
// liste fixe de l'appli : toute autre valeur est ignorée, et ouvrir l'écran ne commande rien.
export default function Recherche() {
  const params = useLocalSearchParams<{ raccourci?: string }>();
  const id = typeof params.raccourci === "string" ? params.raccourci : "";
  const shortcut = findShortcut(id);
  const destination = shortcut?.kind === "place" ? shortcut.name : null;
  return (
    <Screen>
      <Title>Où allez-vous ?</Title>
      <View style={{ gap: 12 }}>
        <Field label="Départ" placeholder="Votre position" editable={false} />
        <Field label="Destination" placeholder="Adresse, gare, aéroport" value={destination ?? ""} editable={false} />
      </View>
      <Card>
        <Heading>La recherche d'adresse arrive bientôt</Heading>
        <Body muted>Bientôt disponible.</Body>
      </Card>
    </Screen>
  );
}
