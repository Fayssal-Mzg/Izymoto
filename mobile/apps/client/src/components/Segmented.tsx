import { Pressable, StyleSheet, Text, View } from "react-native";
import { TOUCH_MIN, colors, radius } from "../theme";

// Choix à deux ou trois options (Maintenant / Plus tard).
export function Segmented<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <View style={styles.wrap}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o.label}
            onPress={() => onChange(o.value)}
            style={[styles.item, on && styles.itemOn]}
          >
            <Text style={[styles.label, on && styles.labelOn]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: "row", backgroundColor: colors.cream, borderRadius: radius.md, padding: 4, gap: 4 },
  item: { flex: 1, minHeight: TOUCH_MIN - 4, borderRadius: radius.sm, alignItems: "center", justifyContent: "center" },
  itemOn: { backgroundColor: colors.navy },
  label: { fontSize: 16, fontWeight: "600", color: colors.navy },
  labelOn: { color: colors.white },
});
