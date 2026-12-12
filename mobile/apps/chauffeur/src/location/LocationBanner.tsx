import { View } from "react-native";
import { useLocationShare } from "./provider";
import { Body, Button, Card, Chip, Heading } from "../ui";

// État du partage de position, visible sur l'accueil et la course. Permission refusée : la course reste
// entièrement possible, seul le client ne voit pas l'arrivée.
export function LocationBanner() {
  const { status, enable } = useLocationShare();

  if (status.kind === "needs-permission") {
    return (
      <Card>
        <Heading>Position non partagée</Heading>
        <Body>Le client ne voit pas votre arrivée. Vous pouvez effectuer la course normalement.</Body>
        <Button label="Activer" variant="secondary" onPress={enable} />
      </Card>
    );
  }
  if (status.kind === "needs-foreground") {
    return <Body muted>Ouvrez l'application pour démarrer le partage de position avec le client.</Body>;
  }
  if (status.kind === "error") {
    return (
      <Card>
        <Heading>Position non partagée</Heading>
        <Body>Le partage n'a pas pu démarrer. Nouvel essai automatique dans quelques secondes.</Body>
      </Card>
    );
  }
  if (status.kind === "sharing") {
    return (
      <View style={{ alignItems: "flex-start" }}>
        <Chip label="Position partagée avec le client de la course" tone="success" />
      </View>
    );
  }
  if (status.kind === "waiting") {
    const time = new Date(status.opensAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
    const day = new Date(status.opensAt).toLocaleDateString("fr-FR", { day: "2-digit", month: "short", timeZone: "Europe/Paris" });
    return <Body muted>Le partage de position démarrera le {day} à {time}, une heure avant le départ.</Body>;
  }
  return null;
}
