import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getFirebaseAuth, getPushPermission } from "@izymoto/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { clientApi } from "../src/api/instance";
import { MapBackground } from "../src/components/MapBackground";
import { LaterPicker } from "../src/components/LaterPicker";
import { Row } from "../src/components/Row";
import { SearchBar } from "../src/components/SearchBar";
import { Segmented } from "../src/components/Segmented";
import { ShortcutChip } from "../src/components/ShortcutChip";
import { TopPanel } from "../src/components/TopPanel";
import { LOCATION_INTRO_KEY, PUSH_INTRO_KEY } from "../src/constants";
import { manualEntryMessage } from "../src/home/locationFlow";
import { MENU_ITEMS, SHORTCUTS, shortcutAction, type Shortcut } from "../src/home/shortcuts";
import { useUserLocation } from "../src/home/useUserLocation";
import { useSession } from "../src/session";
import { departPlaceholder } from "../src/trip/departState";
import { initialWhen, setDraft } from "../src/trip/draft";
import { ensureRef, useAutoDepart, useDraft, useRecents } from "../src/trip/hooks";
import { validateLater } from "../src/trip/when";
import type { TripPoint } from "../src/api/types";
import { Loading, Spinner } from "../src/ui";
import { TOUCH_MIN, colors, radius, spacing } from "../src/theme";

// Accueil (M4c-0, D-027) : carte plein écran centrée sur le client ; panneau en haut (carte visible derrière) :
// « Prise en charge immédiate / plus tard », « Où allez-vous ? », adresse de départ (position, via le serveur), et,
// panneau déplié, raccourcis et dernières adresses. Aucun prix ni statut ici ; le moment choisi part dans le brouillon.
export default function Home() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { session } = useSession();
  const { step, position, refresh } = useUserLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const draft = useDraft();
  const { resolving, message: departMessage } = useAutoDepart(session.status === "ready" && session.gate.kind === "active" ? position : null);
  const { recents } = useRecents();
  const [later, setLaterState] = useState<Date>(() => initialWhen(draft, new Date()).later);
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

  const setMode = (mode: "now" | "later") => setDraft({ mode, later: mode === "later" ? later : null });
  const setLater = (next: Date) => {
    setLaterState(next);
    setDraft({ later: next });
  };
  const laterError = draft.mode === "later" ? validateLater(later, new Date()) : null;
  const departText = draft.depart ? (draft.depart.name ?? draft.depart.address) : null;

  const onRecent = async (point: TripPoint) => {
    try {
      toSearch(await ensureRef(point));
    } catch {
      toSearch(null);
    }
  };

  const message = step === "loading" ? null : manualEntryMessage(step);

  return (
    <View style={styles.root}>
      <MapBackground position={position} />
      <TopPanel
        expanded={expanded}
        onExpandedChange={setExpanded}
        more={
          <View style={{ gap: spacing.md }}>
            <View style={styles.chips}>
              {SHORTCUTS.map((shortcut) => (
                <ShortcutChip key={shortcut.id} label={shortcut.label} onPress={() => void onShortcut(shortcut)} />
              ))}
            </View>
            {recents.slice(0, 3).map((p) => (
              <Row key={p.address} title={p.name ?? p.address} subtitle={p.name ? p.address : undefined} onPress={() => void onRecent(p)} />
            ))}
          </View>
        }
      >
        <View style={styles.topRow}>
          <Pressable accessibilityRole="button" accessibilityLabel="Menu" onPress={() => setMenuOpen((open) => !open)} style={styles.menuButton}>
            <View style={styles.bar} />
            <View style={styles.bar} />
            <View style={styles.bar} />
          </Pressable>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.caption}>Prise en charge</Text>
            <Segmented
              options={[{ value: "now", label: "Immédiate" }, { value: "later", label: "Plus tard" }]}
              value={draft.mode}
              onChange={setMode}
            />
          </View>
        </View>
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
            {draft.mode === "later" ? <LaterPicker later={later} onChange={setLater} error={laterError} /> : null}
            <SearchBar onPress={() => toSearch(null)} />
            <Pressable accessibilityRole="button" accessibilityLabel="Modifier le départ" onPress={() => router.push("/recherche?depart=1")} style={styles.departRow}>
              <View style={styles.departDot} />
              {resolving ? <Spinner /> : null}
              <Text style={[styles.departText, !departText && { color: colors.muted }]} numberOfLines={1}>
                {departText ?? departPlaceholder({ resolving })}
              </Text>
            </Pressable>
            {departMessage && !departText ? <Text style={styles.message}>{departMessage}</Text> : null}
            {message ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Ouvrir les réglages du téléphone" onPress={() => void Linking.openSettings()}>
                <Text style={styles.message}>{message} Activer dans les réglages</Text>
              </Pressable>
            ) : null}
          </>
        )}
      </TopPanel>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.mapFallback },
  caption: { fontSize: 12, fontWeight: "600", color: colors.muted },
  topRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  menuButton: {
    width: TOUCH_MIN,
    height: TOUCH_MIN,
    borderRadius: TOUCH_MIN / 2,
    backgroundColor: colors.cream,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  bar: { width: 20, height: 2, borderRadius: 1, backgroundColor: colors.navy },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  departRow: { minHeight: TOUCH_MIN, flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingHorizontal: spacing.xs },
  departDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.mint },
  departText: { flex: 1, fontSize: 15, fontWeight: "600", color: colors.navy },
  message: { fontSize: 14, color: colors.muted, textDecorationLine: "underline" },
  menuRow: { minHeight: TOUCH_MIN + 4, justifyContent: "center", borderRadius: radius.sm, paddingHorizontal: spacing.sm },
  menuLabel: { fontSize: 18, fontWeight: "600", color: colors.navy },
});
