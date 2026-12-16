import { Image, StyleSheet, Text, View } from "react-native";
import { formatRating, initialsOf, motoLabel, type RideDriver } from "../ride/ride";
import { colors, radius, spacing } from "../theme";

// Fiche du chauffeur (D-032, D-036) : photo ou initiales, prénom, note « 4,8 · 10+ » si publiée, moto et plaque.
// Le nom de famille, le numéro (affiché nulle part : seul le bouton « Appeler » l'utilise) et tout autre champ
// ne sont jamais reçus ni affichés.
export function DriverCard({ driver }: { driver: RideDriver }) {
  const rating = formatRating(driver.rating);
  const moto = motoLabel(driver.moto);
  return (
    <View style={styles.row} accessibilityLabel={`Chauffeur ${driver.firstName}${driver.moto.plate ? `, plaque ${driver.moto.plate}` : ""}`}>
      {driver.photoUrl ? (
        <Image source={{ uri: driver.photoUrl }} style={styles.avatar} accessibilityIgnoresInvertColors />
      ) : (
        <View style={[styles.avatar, styles.initials]}>
          <Text style={styles.initialsText}>{initialsOf(driver.firstName)}</Text>
        </View>
      )}
      <View style={styles.info}>
        <Text style={styles.name}>
          {driver.firstName || "Votre chauffeur"}
          {rating ? <Text style={styles.rating}>{`   ★ ${rating}`}</Text> : null}
        </Text>
        {moto ? <Text style={styles.moto}>{moto}</Text> : null}
      </View>
      {driver.moto.plate ? (
        <View style={styles.plate}>
          <Text style={styles.plateText}>{driver.moto.plate}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  avatar: { width: 52, height: 52, borderRadius: 26, backgroundColor: colors.mintSoft },
  initials: { alignItems: "center", justifyContent: "center", backgroundColor: colors.mint },
  initialsText: { fontSize: 22, fontWeight: "700", color: colors.navy },
  info: { flex: 1, gap: 2 },
  name: { fontSize: 18, fontWeight: "700", color: colors.navy },
  rating: { fontSize: 15, fontWeight: "600", color: colors.muted },
  moto: { fontSize: 14, color: colors.muted },
  plate: { borderWidth: 1.5, borderColor: colors.navy, borderRadius: radius.sm, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  plateText: { fontSize: 15, fontWeight: "700", color: colors.navy, letterSpacing: 1 },
});
