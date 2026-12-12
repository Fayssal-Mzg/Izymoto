import { useState } from "react";
import { Platform, View } from "react-native";
import { useRouter } from "expo-router";
import * as Location from "expo-location";
import { useLocationShare } from "../src/location/provider";
import { Body, Button, ErrorText, Screen, Title } from "../src/ui";

// Écran d'information affiché AVANT la fenêtre système de permission de position. Refuser reste possible :
// la course est alors entièrement possible, mais le client ne voit pas l'arrivée.
export default function PermissionPosition() {
  const router = useRouter();
  const { permissionChanged } = useLocationShare();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  const proceed = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await Location.requestForegroundPermissionsAsync();
      await permissionChanged();
      if (result.granted) close();
      else setError("La position est désactivée : le client ne verra pas votre arrivée. Vous pourrez l'activer dans les réglages du téléphone.");
    } catch (e) {
      console.warn("Permission de position impossible", e);
      setError("L'activation n'a pas pu aboutir. Réessayez plus tard.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Title>Partager votre position pendant les courses</Title>
      <Body>
        Quand vous acceptez une course, votre position est envoyée toutes les quelques secondes au client de cette course uniquement, jusqu'à la fin de
        la course. Seule la dernière position est conservée ; elle est effacée à la fin de la course (au plus tard sous 24 h). Rien n'est envoyé hors course.
      </Body>
      {Platform.OS === "android" && Number(Platform.Version) >= 33 ? (
        <Body muted>Sous Android 13 et plus, autorisez aussi les notifications : la notification de partage (« Course en cours : position partagée ») est obligatoire pendant la course.</Body>
      ) : null}
      <Body muted>
        Vous pouvez refuser : la course reste possible, mais le client ne verra pas votre arrivée.
      </Body>
      <ErrorText>{error}</ErrorText>
      <View style={{ gap: 12 }}>
        <Button label="Continuer" onPress={() => void proceed()} loading={busy} />
        <Button label="Plus tard" variant="link" onPress={close} disabled={busy} />
      </View>
    </Screen>
  );
}
