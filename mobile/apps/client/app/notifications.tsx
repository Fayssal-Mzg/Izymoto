import { useState } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getFirebaseAuth, registerForPush, requestPushPermission } from "@izymoto/shared";
import { PUSH_INTRO_KEY } from "../src/constants";
import { Body, Button, ErrorText, Screen, Title } from "../src/ui";

// Écran d'explication affiché AVANT la fenêtre système de permission.
export default function NotificationsIntro() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  const later = async () => {
    const uid = getFirebaseAuth().currentUser?.uid;
    if (uid) await AsyncStorage.setItem(PUSH_INTRO_KEY + uid, "1").catch(() => undefined);
    close();
  };

  const enable = async () => {
    const user = getFirebaseAuth().currentUser;
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      const permission = await requestPushPermission();
      if (permission === "granted") {
        await registerForPush(await user.getIdToken(), "client");
        close();
      } else {
        await AsyncStorage.setItem(PUSH_INTRO_KEY + user.uid, "1").catch(() => undefined);
        setError("Les notifications sont désactivées. Vous pourrez les activer dans les réglages de votre téléphone.");
      }
    } catch (e) {
      console.warn("Activation des notifications impossible", e);
      setError("L'activation n'a pas pu aboutir. Réessayez plus tard.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Title>Être prévenu du suivi de vos courses</Title>
      <Body>
        Izymoto vous prévient lorsque votre course est confirmée, que votre chauffeur arrive ou que votre réservation change. Sans notification, vous risquez de manquer ces informations.
      </Body>
      <Body muted>Vous pouvez les désactiver à tout moment dans les réglages de votre téléphone.</Body>
      <ErrorText>{error}</ErrorText>
      <View style={{ gap: 12 }}>
        <Button label="Activer les notifications" onPress={() => void enable()} loading={busy} />
        <Button label="Plus tard" variant="link" onPress={() => void later()} disabled={busy} />
      </View>
    </Screen>
  );
}
