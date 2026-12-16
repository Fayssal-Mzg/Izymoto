import { useState } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import * as Location from "expo-location";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { BigButton } from "../src/components/BigButton";
import { LOCATION_INTRO_KEY } from "../src/constants";
import { LOCATION_EXPLANATION } from "../src/home/locationFlow";
import { Body, Button, Screen, Title } from "../src/ui";

// Explication AVANT la fenêtre système de position. Refuser reste possible : le départ se saisit à la main.
export default function PermissionPosition() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const close = async () => {
    await AsyncStorage.setItem(LOCATION_INTRO_KEY, "1").catch(() => undefined);
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const proceed = async () => {
    setBusy(true);
    try {
      await Location.requestForegroundPermissionsAsync();
    } catch (error) {
      console.warn("Permission de position impossible", error);
    } finally {
      setBusy(false);
    }
    await close();
  };

  return (
    <Screen>
      <Title>{LOCATION_EXPLANATION.title}</Title>
      <Body>{LOCATION_EXPLANATION.body}</Body>
      <Body muted>{LOCATION_EXPLANATION.note}</Body>
      <View style={{ gap: 12 }}>
        <BigButton label={LOCATION_EXPLANATION.accept} onPress={() => void proceed()} loading={busy} />
        <Button label={LOCATION_EXPLANATION.later} variant="link" onPress={() => void close()} disabled={busy} />
      </View>
    </Screen>
  );
}
