import Constants from "expo-constants";
import { Platform, StyleSheet, Text, View } from "react-native";
import MapView, { Marker, PROVIDER_GOOGLE } from "react-native-maps";
import { PARIS_CENTER, type Coordinates } from "../home/shortcuts";
import { MAP_UNAVAILABLE_TEXT, mapMode } from "../home/mapSupport";
import { colors } from "../theme";
import { PositionMarker } from "./PositionMarker";

// Carte plein écran. Android : Google Maps (clé fournie au build) ; iOS : Apple Maps. Sans clé Android :
// fond neutre et message, sans plantage. Aucune donnée de la carte n'est envoyée au serveur Izymoto.
const extra = Constants.expoConfig?.extra as { mapsAndroidKeyConfigured?: boolean } | undefined;

export function MapBackground({ position }: { position: Coordinates | null }) {
  const mode = mapMode({ os: Platform.OS, androidKeyConfigured: extra?.mapsAndroidKeyConfigured === true });
  if (mode === "unavailable") {
    return (
      <View style={[StyleSheet.absoluteFill, styles.fallback]} accessibilityLabel="Carte indisponible">
        <Text style={styles.fallbackText}>{MAP_UNAVAILABLE_TEXT}</Text>
      </View>
    );
  }
  const center = position ?? PARIS_CENTER;
  return (
    <MapView
      style={StyleSheet.absoluteFill}
      provider={Platform.OS === "android" ? PROVIDER_GOOGLE : undefined}
      region={{ ...center, latitudeDelta: position ? 0.02 : 0.12, longitudeDelta: position ? 0.02 : 0.12 }}
      showsUserLocation={false}
      showsMyLocationButton={false}
      toolbarEnabled={false}
      rotateEnabled={false}
      pitchEnabled={false}
    >
      {position ? (
        <Marker coordinate={position} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false} accessibilityLabel="Votre position">
          <PositionMarker />
        </Marker>
      ) : null}
    </MapView>
  );
}

const styles = StyleSheet.create({
  fallback: { backgroundColor: colors.mapFallback, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  fallbackText: { fontSize: 15, color: colors.muted, textAlign: "center" },
});
