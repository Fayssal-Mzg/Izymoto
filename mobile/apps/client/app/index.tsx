import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getFirebaseAuth, getPushPermission } from "@izymoto/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { clientApi } from "../src/api/instance";
import { BottomSheet } from "../src/components/BottomSheet";
import { MapBackground } from "../src/components/MapBackground";
import { SearchBar } from "../src/components/SearchBar";
import { ShortcutChip } from "../src/components/ShortcutChip";
import { LOCATION_INTRO_KEY, PUSH_INTRO_KEY } from "../src/constants";
import { manualEntryMessage } from "../src/home/locationFlow";
import { MENU_ITEMS, SHORTCUTS, shortcutAction, type Shortcut } from "../src/home/shortcuts";
import { useUserLocation } from "../src/home/useUserLocation";
import { useSession } from "../src/session";
import { setDraft } from "../src/trip/draft";
import { ensureRef } from "../src/trip/hooks";
import type { TripPoint } from "../src/api/types";
import { Loading } from "../src/ui";
import { TOUCH_MIN, colors, radius, spacing } from "../src/theme";

// Accueil (M4c-0, D-027) : carte plein écran centrée sur le client, « Où allez-vous ? », raccourcis, menu.
// Aucun appel serveur, aucun prix, aucun statut : la recherche et la commande arrivent avec le lot M4c.
export default function Home() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { session } = useSession();
  const { step, position, refresh } = useUserLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [focusTick, setFocusTick] = useState(0);
  const active = session.status === "ready" && session.gate.kind === "active";

  // Retour d'un autre écran (explication de position, réglages du téléphone) : relecture de l'état réel.
  useFocusEffect(
    useCallback(() => {
      void refresh();
      setFocusTick((n) => n + 1);
    }, [refresh])
  );

  // Première visite sans autorisation : écran d'explication avant toute fenêtre système, une seule fois. Il vient
  // APRÈS l'explication des notifications (affichée par le démarrage tant qu'elle est en attente) : à la fermeture
  // de celle-ci, l'accueil reprend le focus et ce contrôle est refait.
  useEffect(() => {
    if (!active || step !== "explain") return;
    let cancelled = false;
    void (async () => {
      const seen = await AsyncStorage.getItem(LOCATION_INTRO_KEY).catch(() => "1");
      if (cancelled || seen) return;
      const uid = getFirebaseAuth().currentUser?.uid;
      const pushPending =
        uid !== undefined &&
        (await getPushPermission().catch(() => "granted")) === "undetermined" &&
        !(await AsyncStorage.getItem(PUSH_INTRO_KEY + uid).catch(() => "1"));
      if (!cancelled && !pushPending) router.push("/permission-position");
    })();
    return () => {
      cancelled = true;
    };
  }, [active, step, focusTick, router]);

  if (!active) return <Loading />;

  const toSearch = (arrivee: TripPoint | null) => {
    setDraft({ arrivee });
    router.push(arrivee ? "/recherche?auto=1" : "/recherche");
  };

  const onShortcut = async (shortcut: Shortcut) => {
    const action = shortcutAction(shortcut);
    if (action.type === "search") {
      toSearch(action.destination);
      return;
    }
    // Domicile / Travail : lieu enregistré s'il existe, sinon écran des lieux pour le créer.
    try {
      const place = (await clientApi.savedPlaces()).find((p) => p.kind === action.kind);
      if (!place) {
        router.push("/lieux");
        return;
      }
      // Le lieu enregistré n'a pas de référence : elle est retrouvée par la recherche d'adresse (sinon, saisie libre).
      const resolved = await ensureRef({ address: place.address, lat: place.lat, lng: place.lng, name: place.label });
      toSearch(resolved);
    } catch {
      router.push("/lieux");
    }
  };

  const message = step === "loading" ? null : manualEntryMessage(step);

  return (
    <View style={styles.root}>
      <MapBackground position={position} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Menu"
        onPress={() => setMenuOpen((open) => !open)}
        style={[styles.menuButton, { top: insets.top + spacing.sm }]}
      >
        <View style={styles.bar} />
        <View style={styles.bar} />
        <View style={styles.bar} />
      </Pressable>
      <BottomSheet>
        {menuOpen ? (
          <View style={{ gap: spacing.xs }}>
            {MENU_ITEMS.map((item) => (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                onPress={() => {
                  setMenuOpen(false);
                  router.push(item.path);
                }}
                style={styles.menuRow}
              >
                <Text style={styles.menuLabel}>{item.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : (
          <>
            <SearchBar onPress={() => toSearch(null)} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {SHORTCUTS.map((shortcut) => (
                <ShortcutChip key={shortcut.id} label={shortcut.label} onPress={() => void onShortcut(shortcut)} />
              ))}
            </ScrollView>
            {message ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Ouvrir les réglages du téléphone" onPress={() => void Linking.openSettings()}>
                <Text style={styles.message}>{message} Activer dans les réglages</Text>
              </Pressable>
            ) : null}
          </>
        )}
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.mapFallback },
  menuButton: {
    position: "absolute",
    left: spacing.lg,
    width: TOUCH_MIN,
    height: TOUCH_MIN,
    borderRadius: TOUCH_MIN / 2,
    backgroundColor: colors.white,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  bar: { width: 20, height: 2, borderRadius: 1, backgroundColor: colors.navy },
  chips: { gap: spacing.sm, paddingRight: spacing.lg },
  message: { fontSize: 14, color: colors.muted, textDecorationLine: "underline" },
  menuRow: { minHeight: TOUCH_MIN + 4, justifyContent: "center", borderRadius: radius.sm, paddingHorizontal: spacing.sm },
  menuLabel: { fontSize: 18, fontWeight: "600", color: colors.navy },
});
