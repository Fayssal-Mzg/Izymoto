import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BottomSheet } from "../src/components/BottomSheet";
import { MapBackground } from "../src/components/MapBackground";
import { SearchBar } from "../src/components/SearchBar";
import { ShortcutChip } from "../src/components/ShortcutChip";
import { LOCATION_INTRO_KEY } from "../src/constants";
import { manualEntryMessage } from "../src/home/locationFlow";
import { MENU_ITEMS, SHORTCUTS, shortcutAction, type Shortcut } from "../src/home/shortcuts";
import { useUserLocation } from "../src/home/useUserLocation";
import { useSession } from "../src/session";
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
  const active = session.status === "ready" && session.gate.kind === "active";

  // Retour d'un autre écran (explication de position, réglages du téléphone) : relecture de l'état réel.
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh])
  );

  // Première visite sans autorisation : écran d'explication avant toute fenêtre système, une seule fois.
  useEffect(() => {
    if (!active || step !== "explain") return;
    let cancelled = false;
    void AsyncStorage.getItem(LOCATION_INTRO_KEY)
      .catch(() => "1")
      .then((seen) => {
        if (!cancelled && !seen) router.push("/permission-position");
      });
    return () => {
      cancelled = true;
    };
  }, [active, step, router]);

  if (!active) return <Loading />;

  const onShortcut = (shortcut: Shortcut) => {
    const action = shortcutAction(shortcut);
    if (action.type === "coming-soon") router.push("/lieux");
    else router.push({ pathname: "/recherche", params: { raccourci: shortcut.id } });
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
            <SearchBar onPress={() => router.push("/recherche")} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {SHORTCUTS.map((shortcut) => (
                <ShortcutChip key={shortcut.id} label={shortcut.label} onPress={() => onShortcut(shortcut)} />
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
