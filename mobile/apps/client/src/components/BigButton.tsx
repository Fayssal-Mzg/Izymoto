import { ActivityIndicator, Pressable, StyleSheet, Text } from "react-native";
import { BIG_BUTTON_HEIGHT, colors, radius, typography } from "../theme";

// Gros bouton principal : un seul par écran (D-027). Vert foncé, texte blanc, pleine largeur.
export function BigButton({
  label,
  onPress,
  disabled,
  loading,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
}) {
  const inactive = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!inactive, busy: !!loading }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [styles.button, (pressed || inactive) && styles.dim]}
    >
      {loading ? <ActivityIndicator color={colors.white} /> : <Text style={styles.label}>{label}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: BIG_BUTTON_HEIGHT,
    borderRadius: radius.md,
    backgroundColor: colors.navy,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  dim: { opacity: 0.6 },
  label: { ...typography.button, color: colors.white },
});
