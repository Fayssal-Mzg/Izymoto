import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from "react-native-maps";
import { currentMapMode } from "../home/currentMapMode";
import { MAP_UNAVAILABLE_TEXT } from "../home/mapSupport";
import { fitPoints, phaseOf, type RideView } from "../ride/ride";
import { decodePolyline } from "../trip/polyline";
import { colors } from "../theme";

const REFIT_MIN_GAP_MS = 20_000;

// Carte de la course : départ, arrivée, moto du chauffeur en direct (position de CETTE course seulement, fournie par
// le serveur) et itinéraire restant. Sans carte disponible : fond neutre. La caméra se recadre au changement d'étape
// puis au plus toutes les 20 s, pour ne pas lutter contre un client qui déplace la carte.
export function RideMap({ view, bottomPadding }: { view: RideView; bottomPadding: number }) {
  const ref = useRef<MapView>(null);
  const mode = currentMapMode();
  const lastFit = useRef<{ key: string; at: number } | null>(null);
  const [track, setTrack] = useState(true);
  const line = useMemo(() => (view.tracking?.polyline ? decodePolyline(view.tracking.polyline) : []), [view.tracking?.polyline]);
  const driver = view.tracking?.position ?? null;
  const phase = phaseOf(view.status);
  const points = fitPoints(view);
  const key = `${phase}:${driver ? "d" : "-"}`;
  const driverKey = driver ? `${driver.lat.toFixed(4)},${driver.lng.toFixed(4)}` : "";

  // Les marqueurs « vue personnalisée » ne sont redessinés qu'au démarrage (performance Android), le temps du rendu initial.
  useEffect(() => {
    const t = setTimeout(() => setTrack(false), 800);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (mode !== "native" || points.length === 0) return;
    const now = Date.now();
    const last = lastFit.current;
    if (last && last.key === key && now - last.at < REFIT_MIN_GAP_MS) return;
    lastFit.current = { key, at: now };
    const coords = points.map((p) => ({ latitude: p.lat, longitude: p.lng }));
    const timer = setTimeout(() => {
      if (coords.length === 1) {
        const [c] = coords;
        if (c) ref.current?.animateToRegion({ ...c, latitudeDelta: 0.02, longitudeDelta: 0.02 }, 400);
      } else {
        ref.current?.fitToCoordinates(coords, { edgePadding: { top: 120, right: 50, bottom: bottomPadding, left: 50 }, animated: true });
      }
    }, 250);
    return () => clearTimeout(timer);
    // `driverKey` : la moto qui bouge relance le contrôle (limité par REFIT_MIN_GAP_MS).
  }, [mode, key, driverKey, bottomPadding]);

  if (mode === "unavailable") {
    return (
      <View style={[StyleSheet.absoluteFill, styles.fallback]} accessibilityLabel="Carte indisponible">
        <Text style={styles.fallbackText}>{MAP_UNAVAILABLE_TEXT}</Text>
      </View>
    );
  }
  const start = points[0];
  return (
    <MapView
      ref={ref}
      style={StyleSheet.absoluteFill}
      provider={Platform.OS === "android" ? PROVIDER_GOOGLE : undefined}
      initialRegion={{ latitude: start?.lat ?? 48.8566, longitude: start?.lng ?? 2.3522, latitudeDelta: 0.06, longitudeDelta: 0.06 }}
      toolbarEnabled={false}
      rotateEnabled={false}
      pitchEnabled={false}
    >
      {line.length > 1 ? <Polyline coordinates={line} strokeColor={colors.navy} strokeWidth={5} /> : null}
      {view.departCoords ? (
        <Marker coordinate={{ latitude: view.departCoords.lat, longitude: view.departCoords.lng }} pinColor={colors.mint} title="Départ" tracksViewChanges={false} />
      ) : null}
      {view.arriveeCoords ? (
        <Marker coordinate={{ latitude: view.arriveeCoords.lat, longitude: view.arriveeCoords.lng }} pinColor={colors.navy} title="Arrivée" tracksViewChanges={false} />
      ) : null}
      {driver ? (
        <Marker
          coordinate={{ latitude: driver.lat, longitude: driver.lng }}
          anchor={{ x: 0.5, y: 0.5 }}
          tracksViewChanges={track}
          accessibilityLabel="Votre chauffeur"
          opacity={driver.stale ? 0.55 : 1}
        >
          <View style={styles.moto}>
            <View style={styles.motoDot} />
          </View>
        </Marker>
      ) : null}
    </MapView>
  );
}

const styles = StyleSheet.create({
  fallback: { backgroundColor: colors.mapFallback, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  fallbackText: { fontSize: 15, color: colors.muted, textAlign: "center" },
  moto: { width: 34, height: 34, borderRadius: 17, backgroundColor: colors.navy, alignItems: "center", justifyContent: "center", borderWidth: 3, borderColor: colors.white },
  motoDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.mint },
});
