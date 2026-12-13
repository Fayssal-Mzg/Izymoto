import { useEffect, useState } from "react";
import { Switch, View } from "react-native";
import { useRouter } from "expo-router";
import { apiErrorMessage, coursePath, setAvailability } from "@izymoto/shared";
import { PoolCard } from "../src/RideCards";
import { useHiddenRides, usePool } from "../src/hooks";
import { useSession } from "../src/session";
import { LocationBanner } from "../src/location/LocationBanner";
import { Body, Button, Card, Chip, ErrorText, Heading, Loading, Screen, Title, colors } from "../src/ui";

// Accueil : interrupteur en service / hors service (route serveur, jamais d'écriture directe) et
// offres en temps réel, seulement quand le compte est actif ET en service.
export default function Home() {
  const { session } = useSession();
  if (session.status !== "ready") return <Loading />;
  return <HomeContent uid={session.user.uid} online={session.availability === "online"} />;
}

function HomeContent({ uid, online }: { uid: string; online: boolean }) {
  const router = useRouter();
  const [target, setTarget] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const switching = target !== null;
  const pool = usePool(online && !switching);
  const hiddenRides = useHiddenRides(uid);
  const { purge } = hiddenRides;

  // Purge simple des offres masquées qui ne sont plus dans le pool (liste complète du serveur seulement).
  useEffect(() => {
    if (online && !pool.loading && !pool.error) purge(pool.items.map((r) => r.id));
  }, [online, pool.loading, pool.error, pool.items, purge]);

  const toggle = async (next: boolean) => {
    if (switching) return;
    setTarget(next);
    setError(null);
    // Hors service : l'écoute des offres est arrêtée AVANT l'appel, pour qu'aucune écoute ouverte
    // ne soit refusée par le serveur au moment du changement.
    if (!next) pool.stop();
    try {
      await setAvailability(next ? "online" : "offline");
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      setTarget(null);
    }
  };

  const shownOnline = target ?? online;
  const offers = hiddenRides.visible(pool.items);
  const hiddenCount = pool.items.length - offers.length;

  return (
    <Screen>
      <Title>Bonjour</Title>
      <LocationBanner />
      <Card>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <View style={{ flex: 1, gap: 6 }}>
            <Heading>{shownOnline ? "En service" : "Hors service"}</Heading>
            <Body muted>
              {shownOnline ? "Vous recevez les nouvelles courses et les notifications." : "Passez en service pour voir et accepter des courses."}
            </Body>
          </View>
          <Switch
            accessibilityLabel="En service"
            value={shownOnline}
            disabled={switching}
            onValueChange={(next) => void toggle(next)}
            trackColor={{ true: colors.mint, false: colors.border }}
          />
        </View>
        <ErrorText>{error}</ErrorText>
      </Card>

      {shownOnline ? (
        <View style={{ gap: 12 }}>
          <Heading>Courses disponibles</Heading>
          {pool.loading ? <Body muted>Chargement des courses…</Body> : null}
          <ErrorText>{pool.error}</ErrorText>
          {!pool.loading && !pool.error && offers.length === 0 ? (
            <Body muted>Aucune course disponible pour le moment. Elles apparaissent ici dès qu'elles sont publiées.</Body>
          ) : null}
          {offers.map((ride) => (
            <PoolCard
              key={ride.id}
              ride={ride}
              onOpen={() => router.push(coursePath(ride.id) as never)}
              onHide={() => hiddenRides.hide(ride.id)}
            />
          ))}
          {hiddenCount > 0 ? <Chip label={`${hiddenCount} course${hiddenCount > 1 ? "s" : ""} masquée${hiddenCount > 1 ? "s" : ""} sur cet appareil`} /> : null}
        </View>
      ) : null}

      <View style={{ gap: 12 }}>
        <Button label="Mes courses" onPress={() => router.push("/mes-courses")} />
        <Button label="Mes gains" variant="secondary" onPress={() => router.push("/gains")} />
        <Button label="Mes documents" variant="secondary" onPress={() => router.push("/documents")} />
        <Button label="Aide" variant="secondary" onPress={() => router.push("/aide")} />
        <Button label="Mon profil" variant="secondary" onPress={() => router.push("/profil")} />
      </View>
    </Screen>
  );
}
