import { useRef, type ReactNode } from "react";
import { PanResponder, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { panelOutcome } from "../home/panelGesture";
import { colors, radius, spacing } from "../theme";

// Panneau du haut de l'accueil (carte visible derrière), sous la barre d'état. Replié : `children` ; déplié (glisser
// vers le bas ou toucher la poignée du bas) : `children` puis `more`. Aucune dépendance de gestes : PanResponder.
export function TopPanel({ children, more, expanded, onExpandedChange }: { children: ReactNode; more: ReactNode; expanded: boolean; onExpandedChange: (next: boolean) => void }) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const state = useRef({ expanded, onExpandedChange });
  state.current = { expanded, onExpandedChange };

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderRelease: (_e, g) => {
        const outcome = panelOutcome(g.dy, state.current.expanded);
        if (outcome === "expand") state.current.onExpandedChange(true);
        else if (outcome === "collapse") state.current.onExpandedChange(false);
        else if (outcome === "toggle") state.current.onExpandedChange(!state.current.expanded);
      },
    })
  ).current;

  return (
    <View style={[styles.panel, { paddingTop: insets.top + spacing.sm }]}>
      <ScrollView style={{ maxHeight: height * 0.62 }} contentContainerStyle={{ gap: spacing.md }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {children}
        {expanded ? more : null}
      </ScrollView>
      <View {...responder.panHandlers} style={styles.handleZone} accessible accessibilityRole="button" accessibilityLabel={expanded ? "Replier le panneau" : "Déplier le panneau"} onAccessibilityTap={() => onExpandedChange(!expanded)}>
        <View style={styles.handle} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    backgroundColor: colors.white,
    borderBottomLeftRadius: radius.lg,
    borderBottomRightRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    shadowColor: "#000",
    shadowOpacity: 0.15,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 12,
  },
  handleZone: { height: 32, alignItems: "center", justifyContent: "center" },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border },
});
