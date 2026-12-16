import { Pressable, StyleSheet, Text, View } from "react-native";
import { TOUCH_MIN, colors, radius } from "../theme";

// Réglage par pas (heure, minutes, bagages) : « − valeur + ».
export function Stepper({ label, value, onMinus, onPlus, minusDisabled, plusDisabled }: { label: string; value: string; onMinus: () => void; onPlus: () => void; minusDisabled?: boolean; plusDisabled?: boolean }) {
  return (
    <View style={styles.row} accessible accessibilityLabel={`${label} : ${value}`}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.controls}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${label} moins`} disabled={minusDisabled} onPress={onMinus} style={[styles.btn, minusDisabled && { opacity: 0.4 }]}>
          <Text style={styles.btnText}>−</Text>
        </Pressable>
        <Text style={styles.value}>{value}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={`${label} plus`} disabled={plusDisabled} onPress={onPlus} style={[styles.btn, plusDisabled && { opacity: 0.4 }]}>
          <Text style={styles.btnText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  label: { fontSize: 15, color: colors.muted },
  controls: { flexDirection: "row", alignItems: "center", gap: 14 },
  btn: { width: TOUCH_MIN, height: TOUCH_MIN, borderRadius: radius.pill, backgroundColor: colors.mintSoft, alignItems: "center", justifyContent: "center" },
  btnText: { fontSize: 24, fontWeight: "600", color: colors.navy },
  value: { minWidth: 64, textAlign: "center", fontSize: 18, fontWeight: "700", color: colors.navy },
});
