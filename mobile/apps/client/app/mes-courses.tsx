import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Segmented } from "../src/components/Segmented";
import { detailHref } from "../src/ride/links";
import { formatRideDate, paymentLabel, rideAmountLabel, statusLabel, type HistoryRide, type RideScope } from "../src/ride/history";
import { useRideHistory } from "../src/ride/useHistory";
import { Body, Button, ErrorText, Screen, Title } from "../src/ui";
import { colors, radius, spacing, TOUCH_MIN } from "../src/theme";

// Mes courses (M4f) : « À venir » et « Passées », pages du serveur. Une carte compacte par course ; le détail est
// lu auprès du serveur (jamais de calcul ici).
export default function MesCourses() {
  const [scope, setScope] = useState<RideScope>("upcoming");
  const { rides, nextCursor, loading, moreLoading, error, reload, loadMore } = useRideHistory(scope);
  const router = useRouter();

  return (
    <Screen>
      <Title>Mes courses</Title>
      <Segmented
        options={[{ value: "upcoming", label: "À venir" }, { value: "past", label: "Passées" }]}
        value={scope}
        onChange={setScope}
      />
      <ErrorText>{error}</ErrorText>
      {rides === null ? <ActivityIndicator color={colors.navy} /> : null}
      {rides !== null && rides.length === 0 ? (
        <Body muted>{error ? "Impossible de charger vos courses." : scope === "upcoming" ? "Aucune course à venir." : "Aucune course passée."}</Body>
      ) : null}
      {rides?.map((ride) => (
        <RideCard key={ride.id} ride={ride} onPress={() => router.push(detailHref(ride.id) as never)} />
      ))}
      {rides !== null && error && rides.length === 0 ? <Button label="Réessayer" variant="secondary" onPress={() => void reload()} loading={loading} /> : null}
      {nextCursor ? <Button label="Voir plus" variant="secondary" onPress={() => void loadMore()} loading={moreLoading} /> : null}
    </Screen>
  );
}

function RideCard({ ride, onPress }: { ride: HistoryRide; onPress: () => void }) {
  const amount = rideAmountLabel(ride);
  const payment = paymentLabel(ride.paymentState, ride.status);
  const date = formatRideDate(ride.departureAt);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Course du ${date}, ${ride.depart} vers ${ride.arrivee}, ${statusLabel(ride.status)}`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && { opacity: 0.7 }]}
    >
      <View style={styles.top}>
        <Text style={styles.date}>{date}</Text>
        {amount ? <Text style={styles.amount}>{amount}</Text> : null}
      </View>
      <Text style={styles.route} numberOfLines={1}>{ride.depart || "Départ"}</Text>
      <Text style={styles.route} numberOfLines={1}>→ {ride.arrivee || "Arrivée"}</Text>
      <View style={styles.bottom}>
        <Text style={[styles.status, ride.status === "cancelled" && { color: colors.danger }]}>{statusLabel(ride.status)}</Text>
        {ride.status === "completed" && !ride.rated ? <Text style={styles.hint}>À noter</Text> : payment && ride.paymentState === "failed" ? <Text style={styles.hint}>{payment}</Text> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: spacing.lg, gap: spacing.xs, minHeight: TOUCH_MIN },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  date: { fontSize: 15, fontWeight: "700", color: colors.navy },
  amount: { fontSize: 15, fontWeight: "700", color: colors.navy },
  route: { fontSize: 15, color: colors.text },
  bottom: { flexDirection: "row", justifyContent: "space-between", marginTop: spacing.xs },
  status: { fontSize: 14, fontWeight: "600", color: colors.muted },
  hint: { fontSize: 14, fontWeight: "700", color: colors.navy },
});
