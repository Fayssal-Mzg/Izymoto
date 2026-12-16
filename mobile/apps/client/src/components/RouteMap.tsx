import { useEffect, useMemo, useRef } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from "react-native-maps";
import type { TripPoint } from "../api/types";
import { currentMapMode } from "../home/currentMapMode";
import { MAP_UNAVAILABLE_TEXT } from "../home/mapSupport";
import { decodePolyline } from "../trip/polyline";
import { colors } from "../theme";

// Carte de la proposition : itinéraire tracé (polyligne fournie par le serveur), départ et arrivée.
// Sans carte disponible : fond neutre. L'itinéraire peut manquer (forfait sans Routes) : seuls les repères sont posés.
export function RouteMap({ depart, arrivee, polyline }: { depart: TripPoint; arrivee: TripPoint; polyline: string | null }) {
  const ref = useRef<MapView>(null);
  const line = useMemo(() => (polyline ? decodePolyline(polyline) : []), [polyline]);
  const mode = currentMapMode();

  useEffect(() => {
    if (mode !== "native") return;
    const coords = line.length > 1 ? line : [{ latitude: depart.lat, longitude: depart.lng }, { latitude: arrivee.lat, longitude: arrivee.lng }];
    const timer = setTimeout(
      () => ref.current?.fitToCoordinates(coords, { edgePadding: { top: 80, right: 50, bottom: 360, left: 50 }, animated: true }),
      250
    );
    return () => clearTimeout(timer);
  }, [mode, line, depart.lat, depart.lng, arrivee.lat, arrivee.lng]);

  if (mode === "unavailable") {
    return (
      <View style={[StyleSheet.absoluteFill, styles.fallback]} accessibilityLabel="Carte indisponible">
        <Text style={styles.fallbackText}>{MAP_UNAVAILABLE_TEXT}</Text>
      </View>
    );
  }
  return (
    <MapView
      ref={ref}
      style={StyleSheet.absoluteFill}
      provider={Platform.OS === "android" ? PROVIDER_GOOGLE : undefined}
      initialRegion={{ latitude: depart.lat, longitude: depart.lng, latitudeDelta: 0.1, longitudeDelta: 0.1 }}
      toolbarEnabled={false}
      rotateEnabled={false}
      pitchEnabled={false}
    >
      {line.length > 1 ? <Polyline coordinates={line} strokeColor={colors.navy} strokeWidth={5} /> : null}
      <Marker coordinate={{ latitude: depart.lat, longitude: depart.lng }} pinColor={colors.mint} title="Départ" tracksViewChanges={false} />
      <Marker coordinate={{ latitude: arrivee.lat, longitude: arrivee.lng }} pinColor={colors.navy} title="Arrivée" tracksViewChanges={false} />
    </MapView>
  );
}

const styles = StyleSheet.create({
  fallback: { backgroundColor: colors.mapFallback, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  fallbackText: { fontSize: 15, color: colors.muted, textAlign: "center" },
});
