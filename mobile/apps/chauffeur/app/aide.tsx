import { Linking, View } from "react-native";
import { Body, Button, Screen, Title } from "../src/ui";
import { SUPPORT_EMAIL, SUPPORT_PHONE_DISPLAY, SUPPORT_PHONE_TEL } from "../src/constants";

// Aide : coordonnées d'Izymoto (appel et e-mail).
export default function Aide() {
  return (
    <Screen>
      <Title>Aide</Title>
      <Body>Un problème avec une course, votre compte ou l'application ? Contactez-nous.</Body>
      <View style={{ gap: 12 }}>
        <Button label={`Appeler Izymoto ${SUPPORT_PHONE_DISPLAY}`} onPress={() => void Linking.openURL(`tel:${SUPPORT_PHONE_TEL}`)} />
        <Button label={`Écrire à ${SUPPORT_EMAIL}`} variant="secondary" onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)} />
      </View>
      <Body muted>En cas d'urgence pendant une course, appelez d'abord les secours (112).</Body>
    </Screen>
  );
}
