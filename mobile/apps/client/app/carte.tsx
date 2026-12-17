import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import MapView, { PROVIDER_GOOGLE, type Region } from "react-native-maps";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { describeApiError } from "../src/api/errors";
import { clientApi } from "../src/api/instance";
import type { TripPoint } from "../src/api/types";
import { BigButton } from "../src/components/BigButton";
import { currentMapMode } from "../src/home/currentMapMode";
import { MAP_UNAVAILABLE_TEXT } from "../src/home/mapSupport";
import { PARIS_CENTER } from "../src/home/shortcuts";
import { useUserLocation } from "../src/home/useUserLocation";
import { getDraft, setDraft } from "../src/trip/draft";
import { PIN_MIN_MOVE_METERS, createPinSettler, distanceMeters, parsePinField, setPinned } from "../src/trip/pin";
import { createLatestGuard } from "../src/trip/requestGuard";
import { Spinner } from "../src/ui";
import { colors, radius, spacing } from "../src/theme";

// « Choisir sur la carte » (départ ou destination) : épingle fixe au centre, la carte glisse dessous. L'adresse est
// demandée au serveur (`reverse`, qui donne aussi la référence du devis) seulement à l'arrêt de la carte, avec
// anti-rebond et intervalle minimal (limite de débit). Le champ vient d'un paramètre validé ; le point choisi passe
// par le brouillon en mémoire, jamais par la route.
export default function Carte() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ champ?: string }>();
  const champ = parsePinField(params.champ);
  const { position } = useUserLocation();
  const mapRef = useRef<MapView>(null);
  const start = useRef((champ === "depart" ? getDraft().depart : getDraft().arrivee) ?? null).current;
  const [point, setPoint] = useState<TripPoint | null>(start);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settler = useRef(createPinSettler()).current;
  const guard = useRef(createLatestGuard()).current;
  const lastCoord = useRef<{ latitude: number; longitude: number } | null>(start ? { latitude: start.lat, longitude: start.lng } : null);
  const moved = useRef(false);
  const mode = currentMapMode();

  useEffect(
    () => () => {
      settler.cancel();
      guard.invalidate();
    },
    [settler, guard]
  );

  // Pas de point de départ à montrer : la carte se centre sur la position dès qu'elle est connue (tant que le client n'a pas bougé la carte).
  useEffect(() => {
    if (start || !position || moved.current) return;
    mapRef.current?.animateToRegion({ ...position, latitudeDelta: 0.006, longitudeDelta: 0.006 }, 300);
  }, [position, start]);

  if (mode === "unavailable") {
    return (
      <View style={[styles.root, styles.fallback]}>
        <Text style={styles.fallbackText}>{MAP_UNAVAILABLE_TEXT}</Text>
      </View>
    );
  }

  const onMoving = () => {
    moved.current = true;
    settler.moving();
    guard.invalidate();
  };

  const onSettled = (region: Region) => {
    const center = { latitude: region.latitude, longitude: region.longitude };
    if (lastCoord.current && distanceMeters(lastCoord.current, center) < PIN_MIN_MOVE_METERS) {
      // La carte n'a pas vraiment bougé (ou événement du placement initial) : on garde l'adresse connue.
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setPoint(null);
    const id = guard.next();
    settler.settled(() => {
      clientApi
        .reverse(center.latitude, center.longitude)
        .then((place) => {
          if (!guard.isCurrent(id)) return;
          lastCoord.current = center;
          setPoint(place);
        })
        .catch((e: unknown) => {
          if (!guard.isCurrent(id)) return;
          lastCoord.current = center;
          setError(describeApiError(e));
        })
        .finally(() => {
          if (guard.isCurrent(id)) setLoading(false);
        });
    });
  };

  const confirm = () => {
    if (!point) return;
    setDraft(champ === "depart" ? { depart: point } : { arrivee: point });
    setPinned(champ);
    router.back();
  };

  const initial = start ? { latitude: start.lat, longitude: start.lng } : (position ?? PARIS_CENTER);
  return (
    <View style={styles.root}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        provider={Platform.OS === "android" ? PROVIDER_GOOGLE : undefined}
        initialRegion={{ ...initial, latitudeDelta: start || position ? 0.006 : 0.12, longitudeDelta: start || position ? 0.006 : 0.12 }}
        showsMyLocationButton={false}
        toolbarEnabled={false}
        rotateEnabled={false}
        pitchEnabled={false}
        onRegionChange={onMoving}
        onRegionChangeComplete={onSettled}
      />
      <View pointerEvents="none" style={styles.pinWrap}>
        <View style={styles.pinHead}>
          <View style={styles.pinDot} />
        </View>
        <View style={styles.pinStem} />
      </View>
      <View style={[styles.card, { paddingBottom: insets.bottom + spacing.lg }]}>
        <Text style={styles.caption}>{champ === "depart" ? "Départ" : "Destination"}</Text>
        <View style={styles.addressBox}>
          {loading ? (
            <Spinner />
          ) : error ? (
            <Text style={styles.error}>{error}</Text>
          ) : point ? (
            <Text style={styles.address} numberOfLines={2}>{point.address}</Text>
          ) : (
            <Text style={styles.hint}>Déplacez la carte pour placer l'épingle.</Text>
          )}
        </View>
        <BigButton label="Confirmer ce point" onPress={confirm} disabled={!point || loading} />
      </View>
    </View>
  );
}

const PIN = 30;
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.mapFallback },
  fallback: { alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  fallbackText: { fontSize: 15, color: colors.muted, textAlign: "center" },
  // L'extrémité basse de l'épingle est le centre de l'écran (le centre de la carte, au-dessus de la carte du bas).
  pinWrap: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  pinHead: { width: PIN, height: PIN, borderRadius: PIN / 2, backgroundColor: colors.navy, alignItems: "center", justifyContent: "center", transform: [{ translateY: -(PIN / 2 + 12) }] },
  pinDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.mint },
  pinStem: { position: "absolute", width: 3, height: 12, backgroundColor: colors.navy, transform: [{ translateY: -6 }] },
  card: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.white,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    gap: spacing.md,
    elevation: 12,
  },
  caption: { fontSize: 13, fontWeight: "700", color: colors.muted },
  addressBox: { minHeight: 48, justifyContent: "center" },
  address: { fontSize: 17, fontWeight: "700", color: colors.navy },
  hint: { fontSize: 15, color: colors.muted },
  error: { fontSize: 14, color: colors.danger },
});
