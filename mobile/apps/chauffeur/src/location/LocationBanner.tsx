import { useEffect, useState } from "react";
import { AppState, Platform, View } from "react-native";
import { getPushPermission } from "@izymoto/shared";
import { useLocationShare } from "./provider";
import { Body, Button, Card, Chip, Heading } from "../ui";

// État du partage de position, visible sur l'accueil et la course. Permission refusée : la course reste
// entièrement possible, seul le client ne voit pas l'arrivée.
// Android 13 et plus : sans permission de notification, la notification du service de position n'est pas visible.
function useAndroidNotificationsOff(active: boolean): boolean {
  const [off, setOff] = useState(false);
  useEffect(() => {
    if (!active || Platform.OS !== "android" || Number(Platform.Version) < 33) {
      setOff(false);
      return;
    }
    let cancelled = false;
    const check = () =>
      void getPushPermission()
        .then((p) => !cancelled && setOff(p !== "granted"))
        .catch(() => undefined);
    check();
    const sub = AppState.addEventListener("change", (state) => state === "active" && check());
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [active]);
  return off;
}

export function LocationBanner() {
  const { status, imprecise, enable } = useLocationShare();
  const notificationsOff = useAndroidNotificationsOff(status.kind === "sharing");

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
  if (status.kind === "sharing" && imprecise) {
    return (
      <Card>
        <Heading>Position imprécise</Heading>
        <Body>Activez la position exacte dans les réglages du téléphone : tant que la position est approximative, le client ne voit pas votre arrivée.</Body>
        <Button label="Ouvrir les réglages" variant="secondary" onPress={enable} />
      </Card>
    );
  }
  if (status.kind === "sharing") {
    return (
      <View style={{ alignItems: "flex-start", gap: 8 }}>
        <Chip label="Position partagée avec le client de la course" tone="success" />
        {notificationsOff ? <Body muted>La notification de partage n'est pas visible : autorisez les notifications dans les réglages du téléphone.</Body> : null}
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
