import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { clientApi } from "../src/api/instance";
import { ClientApiError, describeApiError } from "../src/api/errors";
import { DriverCard } from "../src/components/DriverCard";
import { RatingPanel } from "../src/components/RatingPanel";
import { canCancelUpcoming, canRate, canReceipt, canRecommend, formatRideDate, paymentLabel, statusLabel } from "../src/ride/history";
import { courseHref, receiptHref } from "../src/ride/links";
import { cancelledMessage, finalAmountLabel, isRideId, isTerminal, type RideView } from "../src/ride/ride";
import { setDraft } from "../src/trip/draft";
import { formatCents } from "../src/trip/format";
import { recommendPoints } from "../src/trip/recommend";
import { Body, Button, Card, ErrorText, Heading, Loading, Screen, Title } from "../src/ui";
import { spacing } from "../src/theme";

// Détail d'une course (M4f) : trajet, chauffeur (prénom, moto), montant, frais d'annulation, paiement, puis les actions
// utiles à son état : Noter, Reçu, Recommander, Annuler (course à venir, même flux que l'écran de la course), Aide.
// Tout vient du serveur, qui ne renvoie que les courses du compte.
export default function DetailCourse() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  if (!isRideId(id)) return <Redirect href="/mes-courses" />;
  return <Detail id={id} />;
}

function Detail({ id }: { id: string }) {
  const router = useRouter();
  const [view, setView] = useState<RideView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fatal, setFatal] = useState(false);
  const [rating, setRating] = useState(false);
  const [rated, setRated] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await clientApi.ride(id);
      if (!alive.current) return;
      setView(next);
      setError(null);
    } catch (e) {
      if (!alive.current) return;
      setFatal(e instanceof ClientApiError && e.status === 404);
      setError(describeApiError(e));
    }
  }, [id]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  if (!view) {
    if (!error) return <Loading />;
    return (
      <Screen>
        <Title>{fatal ? "Course introuvable" : "Connexion impossible"}</Title>
        <Body>{error}</Body>
        {fatal ? null : <Button label="Réessayer" onPress={() => void load()} />}
        <Button label="Mes courses" variant="secondary" onPress={() => router.replace("/mes-courses")} />
      </Screen>
    );
  }

  const terminal = isTerminal(view.status);
  const fee = view.cancellation && view.cancellation.feeCents > 0 ? view.cancellation.feeCents : null;
  const amount = view.status === "cancelled" ? null : finalAmountLabel(view);
  const payment = paymentLabel(view.paymentState, view.status);
  const points = recommendPoints(view);
  const noted = rated || !canRate(view);

  const recommend = () => {
    if (!points) return;
    setDraft(points);
    router.push("/proposition");
  };

  return (
    <Screen>
      <Title>{view.status === "completed" || view.status === "cancelled" ? statusLabel(view.status) : "Course à venir"}</Title>
      <Body muted>{formatRideDate(view.departureAt)}{view.reservationId ? ` · ${view.reservationId}` : ""}</Body>
      <ErrorText>{error}</ErrorText>

      <Card>
        <Heading>Trajet</Heading>
        <Body>{view.depart || "Départ"}</Body>
        <Body>→ {view.arrivee || "Arrivée"}</Body>
      </Card>

      {view.driver && view.status !== "searching" && view.status !== "cancelled" ? (
        <Card>
          <Heading>Chauffeur</Heading>
          <DriverCard driver={view.driver} />
        </Card>
      ) : null}

      <Card>
        <Heading>Paiement</Heading>
        {amount ? <Body>Montant : {amount}</Body> : null}
        {view.status === "cancelled" ? <Body>{cancelledMessage(view)}</Body> : null}
        {view.status === "cancelled" && fee === null && view.totalCents !== null ? <Body muted>Prix annoncé : {formatCents(view.totalCents)}, non débité.</Body> : null}
        {payment ? <Body muted>{payment}</Body> : null}
      </Card>

      {view.status === "completed" && !noted ? (
        rating ? (
          <Card>
            <RatingPanel rideId={view.id} onRated={() => setRated(true)} onFinished={() => setRating(false)} />
          </Card>
        ) : (
          <Button label="Noter la course" onPress={() => setRating(true)} />
        )
      ) : null}
      {view.status === "completed" && noted && (view.rating ?? 0) > 0 ? <Body muted>Votre note : {"★".repeat(view.rating ?? 0)}</Body> : null}

      <View style={styles.actions}>
        {!terminal ? <Button label="Voir la course" onPress={() => router.push(courseHref(view.id) as never)} /> : null}
        {canReceipt(view) ? <Button label="Voir le reçu" variant="secondary" onPress={() => router.push(receiptHref(view.id) as never)} /> : null}
        {canRecommend(view.status) && points ? <Button label="Recommander" variant={terminal ? "primary" : "secondary"} onPress={recommend} /> : null}
        {!terminal && canCancelUpcoming(view.status) ? (
          <Button label="Annuler la course" variant="danger" onPress={() => router.push(`${courseHref(view.id)}&cancel=1` as never)} />
        ) : null}
        <Button label="Aide" variant="link" onPress={() => router.push("/aide")} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  actions: { gap: spacing.md },
});
