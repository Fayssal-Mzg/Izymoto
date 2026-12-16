import { StyleSheet, View } from "react-native";
import { colors } from "../theme";

// Marqueur de la position du client : point turquoise cerclé de blanc, halo léger.
export function PositionMarker() {
  return (
    <View style={styles.halo}>
      <View style={styles.dot} />
    </View>
  );
}

const styles = StyleSheet.create({
  halo: { width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(104, 209, 191, 0.3)", alignItems: "center", justifyContent: "center" },
  dot: { width: 18, height: 18, borderRadius: 9, backgroundColor: colors.mint, borderWidth: 3, borderColor: colors.white },
});
