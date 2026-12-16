import { Pressable, StyleSheet, Text } from "react-native";
import { TOUCH_MIN, colors, radius } from "../theme";

// Puce de raccourci (Domicile, Travail, CDG...). Une seule ligne, zone de toucher d'au moins 48 pt.
export function ShortcutChip({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, pressed && { opacity: 0.6 }]}
    >
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: TOUCH_MIN,
    paddingHorizontal: 18,
    borderRadius: radius.pill,
    backgroundColor: colors.mintSoft,
    borderWidth: 1,
    borderColor: colors.mint,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { fontSize: 15, fontWeight: "600", color: colors.navy },
});
