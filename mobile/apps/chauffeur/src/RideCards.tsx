import { Linking, Pressable, Text, View } from "react-native";
import {
  formatCents,
  formatDistance,
  formatDuration,
  formatEuros,
  formatRideDate,
  rideStatusLabel,
  rideStepLabel,
  telUrl,
  type ActiveRide,
  type HistoryRide,
  type PoolRide,
} from "@izymoto/shared";
import { Body, Button, Card, Chip, colors } from "./ui";

function Route({ from, to }: { from: string; to: string }) {
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ fontSize: 16, fontWeight: "600", color: colors.text }}>{from || "Zone non précisée"}</Text>
      <Text style={{ fontSize: 14, color: colors.muted }}>vers</Text>
      <Text style={{ fontSize: 16, fontWeight: "600", color: colors.text }}>{to || "Zone non précisée"}</Text>
    </View>
  );
}

function Share({ cents }: { cents: number | null }) {
  return (
    <View style={{ alignItems: "flex-end" }}>
      <Text style={{ fontSize: 12, color: colors.muted }}>Votre part</Text>
      <Text style={{ fontSize: 20, fontWeight: "700", color: "#1B7F63" }}>{formatCents(cents)}</Text>
    </View>
  );
}

// Offre du pool : zones, date, distance, prix, part chauffeur. Aucune donnée personnelle.
export function PoolCard({ ride, onOpen, onHide }: { ride: PoolRide; onOpen: () => void; onHide: () => void }) {
  const meta = [formatDistance(ride.distance), formatDuration(ride.duree), `Prix ${formatEuros(ride.prix)}`].filter(Boolean).join(" · ");
  return (
    <Card>
      <Pressable accessibilityRole="button" accessibilityLabel={`Voir la course ${ride.departZone} vers ${ride.arriveeZone}`} onPress={onOpen}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
          <View style={{ flex: 1, gap: 6 }}>
            {ride.prioriteReservation ? <Chip label="Prioritaire" tone="warning" /> : null}
            <Route from={ride.departZone} to={ride.arriveeZone} />
          </View>
          <Share cents={ride.driverShareCents} />
        </View>
        <Body muted>{formatRideDate(ride.reservationDate)}</Body>
        <Body muted>{meta}</Body>
      </Pressable>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Button label="Voir" onPress={onOpen} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Masquer" variant="secondary" onPress={onHide} />
        </View>
      </View>
    </Card>
  );
}

// Course en cours ou à venir : adresse exacte et téléphone (lisibles seulement pendant la course).
export function ActiveCard({ ride, onOpen }: { ride: ActiveRide; onOpen: () => void }) {
  const phone = telUrl(ride.phone);
  return (
    <Card>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flex: 1, gap: 6 }}>
          <Chip label={rideStepLabel(ride) ?? rideStatusLabel(ride.status)} tone={ride.status === "in_progress" ? "success" : "warning"} />
          <Route from={ride.depart} to={ride.arrivee} />
        </View>
        <Share cents={ride.driverShareCents} />
      </View>
      <Body muted>{formatRideDate(ride.reservationDate)}</Body>
      {phone ? <Button label={`Appeler ${ride.phone}`} variant="secondary" onPress={() => void Linking.openURL(phone)} /> : null}
      <Button label="Ouvrir la course" onPress={onOpen} />
    </Card>
  );
}

// Historique : zones, date, statut, part chauffeur. Ni adresse ni téléphone.
export function HistoryCard({ ride }: { ride: HistoryRide }) {
  return (
    <Card>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flex: 1, gap: 6 }}>
          <Chip label={rideStatusLabel(ride.status)} tone={ride.status === "cancelled" ? "neutral" : "success"} />
          <Route from={ride.departZone} to={ride.arriveeZone} />
        </View>
        <Share cents={ride.driverShareCents} />
      </View>
      <Body muted>{formatRideDate(ride.reservationDate)}</Body>
    </Card>
  );
}
