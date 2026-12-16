import { Pressable, StyleSheet, Text, View } from "react-native";
import { TOUCH_MIN, colors, radius } from "../theme";

// Barre « Où allez-vous ? » : un bouton qui ouvre l'écran de recherche (elle ne se saisit pas ici).
export function SearchBar({ onPress, label = "Où allez-vous ?" }: { onPress: () => void; label?: string }) {
  return (
    <Pressable
      accessibilityRole="search"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.bar, pressed && { opacity: 0.8 }]}
    >
      <View style={styles.dot} />
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: TOUCH_MIN + 8,
    borderRadius: radius.md,
    backgroundColor: colors.cream,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.navy },
  label: { fontSize: 18, fontWeight: "600", color: colors.navy },
});
