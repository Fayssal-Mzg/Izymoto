import { ScrollView, StyleSheet, Text, View } from "react-native";
import { ShortcutChip } from "./ShortcutChip";
import { Stepper } from "./Stepper";
import { MINUTE_STEP, dayOptions, formatDay, formatTime, laterBounds, stepWall, withDay } from "../trip/when";
import { colors, radius, spacing } from "../theme";

// Sélecteur de date et d'heure de « Plus tard » (partagé entre l'accueil et la proposition). Heure de Paris ;
// les bornes sont celles de trip/when.ts, le serveur reste juge.
export function LaterPicker({ later, onChange, error }: { later: Date; onChange: (next: Date) => void; error?: string | null }) {
  const now = new Date();
  const bounds = laterBounds(now);
  const days = dayOptions(now);
  const atMin = later.getTime() <= bounds.min.getTime();
  const atMax = later.getTime() >= bounds.max.getTime();
  return (
    <View style={{ gap: spacing.sm }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
        {days.map((day) => {
          const on = day.getUTCFullYear() === later.getUTCFullYear() && day.getUTCMonth() === later.getUTCMonth() && day.getUTCDate() === later.getUTCDate();
          return (
            <View key={day.getTime()} style={on ? styles.dayOn : undefined}>
              <ShortcutChip label={formatDay(day)} onPress={() => onChange(withDay(later, day, new Date()))} />
            </View>
          );
        })}
      </ScrollView>
      <Stepper label="Heure" value={formatTime(later)} onMinus={() => onChange(stepWall(later, -60, new Date()))} onPlus={() => onChange(stepWall(later, 60, new Date()))} minusDisabled={atMin} plusDisabled={atMax} />
      <Stepper label="Minutes" value={`${String(later.getUTCMinutes()).padStart(2, "0")}`} onMinus={() => onChange(stepWall(later, -MINUTE_STEP, new Date()))} onPlus={() => onChange(stepWall(later, MINUTE_STEP, new Date()))} minusDisabled={atMin} plusDisabled={atMax} />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  error: { fontSize: 14, color: colors.danger },
  dayOn: { borderRadius: radius.pill, borderWidth: 2, borderColor: colors.navy },
});
