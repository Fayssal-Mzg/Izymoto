import { View } from "react-native";
import { useRouter } from "expo-router";
import { coursePath } from "@izymoto/shared";
import { ActiveCard, HistoryCard } from "../src/RideCards";
import { useMyRides } from "../src/hooks";
import { useSession } from "../src/session";
import { Body, ErrorText, Heading, Loading, Screen, Title } from "../src/ui";

// Mes courses : en cours / à venir (adresse et téléphone, tant que la course dure) puis historique
// (zones, date, statut, part chauffeur).
export default function MesCourses() {
  const { session } = useSession();
  if (session.status !== "ready") return <Loading />;
  return <Content uid={session.user.uid} />;
}

function Content({ uid }: { uid: string }) {
  const router = useRouter();
  const { active, history, loading, error } = useMyRides(uid);
  return (
    <Screen>
      <Title>Mes courses</Title>
      <ErrorText>{error}</ErrorText>
      {loading ? <Body muted>Chargement…</Body> : null}
      <View style={{ gap: 12 }}>
        <Heading>En cours et à venir</Heading>
        {!loading && active.length === 0 ? <Body muted>Aucune course en cours ni à venir.</Body> : null}
        {active.map((ride) => (
          <ActiveCard key={ride.id} ride={ride} onOpen={() => router.push(coursePath(ride.id) as never)} />
        ))}
      </View>
      <View style={{ gap: 12 }}>
        <Heading>Historique</Heading>
        {!loading && history.length === 0 ? <Body muted>Votre historique est vide.</Body> : null}
        {history.map((ride) => (
          <HistoryCard key={ride.id} ride={ride} />
        ))}
      </View>
    </Screen>
  );
}
