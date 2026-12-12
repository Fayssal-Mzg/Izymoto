import { useRef, useState } from "react";
import { Alert, Linking, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import {
  RELEASE_REASON_MAX,
  apiErrorMessage,
  availableOptions,
  formatCents,
  formatDistance,
  formatDuration,
  formatEuros,
  formatRideDate,
  googleMapsUrl,
  isValidBookingId,
  navigationTarget,
  rideStatusLabel,
  rideStep,
  rideStepLabel,
  runRideAction,
  telUrl,
  validateReleaseReason,
  wazeUrl,
  type ActiveRide,
  type PoolRide,
  type RideAction,
} from "@izymoto/shared";
import { useHiddenRides, useRideDetail } from "../../src/hooks";
import { useSession } from "../../src/session";
import { LocationBanner } from "../../src/location/LocationBanner";
import { Body, Button, Card, Chip, ErrorText, Field, Heading, Loading, Screen, Title } from "../../src/ui";

// Détail d'une course. Le `bookingId` vient d'un lien, d'une notification ou de la liste : il est
// validé ici, n'accorde aucun droit et ne déclenche AUCUNE action. Chaque action (accepter, démarrer,
// terminer, libérer) demande une confirmation explicite, puis passe par une route du serveur.
export default function CourseDetail() {
  const { bookingId } = useLocalSearchParams<{ bookingId?: string }>();
  const { session } = useSession();
  if (!isValidBookingId(bookingId)) return <Redirect href="/" />;
  if (session.status !== "ready") return <Loading />;
  return <Detail bookingId={bookingId} uid={session.user.uid} />;
}

const ACTION_COPY: Record<RideAction, { title: string; message: string; confirm: string; done: string }> = {
  accept: {
    title: "Accepter cette course ?",
    message: "Vous vous engagez à l'effectuer. L'adresse et le téléphone du client s'afficheront ensuite.",
    confirm: "Accepter",
    done: "Course acceptée.",
  },
  start: { title: "Démarrer la course ?", message: "Le client sera prévenu que la course démarre.", confirm: "Démarrer", done: "Course démarrée." },
  complete: { title: "Terminer la course ?", message: "Confirmez que le client est arrivé à destination.", confirm: "Terminer", done: "Course terminée." },
  en_route: { title: "Partir vers le client ?", message: "Le client sera prévenu que vous êtes en route.", confirm: "Partir", done: "En route." },
  arrived: { title: "Signaler votre arrivée ?", message: "Le client sera prévenu que vous l'attendez.", confirm: "Signaler", done: "Arrivée signalée." },
  release: { title: "Libérer la course ?", message: "Elle sera remise à disposition des autres chauffeurs.", confirm: "Libérer", done: "Course libérée." },
};

function Detail({ bookingId, uid }: { bookingId: string; uid: string }) {
  const router = useRouter();
  const { state, reload } = useRideDetail(bookingId, uid);
  const hiddenRides = useHiddenRides(uid);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [releasing, setReleasing] = useState(false);
  const [reason, setReason] = useState("");
  // Une seule confirmation ouverte à la fois (double appui rapide).
  const pending = useRef(false);

  const leave = (to: "/" | "/mes-courses") => router.replace(to);

  // Confirmation explicite, puis appel serveur. Message d'erreur lisible, jamais brut.
  const confirmAndRun = (action: RideAction, reasonText?: string) => {
    if (pending.current || busy) return;
    pending.current = true;
    const copy = ACTION_COPY[action];
    Alert.alert(copy.title, copy.message, [
      { text: "Annuler", style: "cancel", onPress: () => { pending.current = false; } },
      {
        text: copy.confirm,
        style: action === "release" ? "destructive" : "default",
        onPress: () => {
          void (async () => {
            setBusy(true);
            pending.current = false;
            setError(null);
            try {
              await runRideAction(action, bookingId, reasonText);
              if (action === "accept") reload(); // les droits de lecture changent : relire la réservation
              if (action === "release") {
                Alert.alert(copy.done);
                leave("/");
              } else if (action === "complete") {
                Alert.alert(copy.done);
                leave("/mes-courses");
              }
            } catch (e) {
              setError(apiErrorMessage(e));
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ], { cancelable: true, onDismiss: () => { pending.current = false; } });
  };

  const submitRelease = () => {
    const check = validateReleaseReason(reason);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    setError(null);
    confirmAndRun("release", check.reason);
  };

  const openUrl = (url: string | null) => {
    if (!url) return;
    Linking.openURL(url).catch(() => setError("Impossible d'ouvrir l'itinéraire sur ce téléphone."));
  };

  if (state.status === "loading") return <Loading />;
  if (state.status === "denied") {
    return (
      <Screen>
        <Title>Course</Title>
        <Body>Passez en service pour voir cette course.</Body>
        <Button label="Retour à l'accueil" onPress={() => leave("/")} />
      </Screen>
    );
  }
  if (state.kind === "gone") {
    return (
      <Screen>
        <Title>Course</Title>
        <Body>Cette course n'est plus disponible.</Body>
        <Body muted>Elle a peut-être été acceptée par un autre chauffeur ou annulée.</Body>
        <Button label="Retour à l'accueil" onPress={() => leave("/")} />
      </Screen>
    );
  }

  if (state.kind === "pool") {
    const ride: PoolRide = state.ride;
    const options = availableOptions("pool", null);
    return (
      <Screen>
        <Title>Course disponible</Title>
        <Card>
          {ride.prioriteReservation ? <Chip label="Prioritaire" tone="warning" /> : null}
          <Heading>{ride.departZone || "Zone non précisée"}</Heading>
          <Body muted>vers</Body>
          <Heading>{ride.arriveeZone || "Zone non précisée"}</Heading>
          <Body>{formatRideDate(ride.reservationDate)}</Body>
          <Body muted>{[formatDistance(ride.distance), formatDuration(ride.duree)].filter(Boolean).join(" · ")}</Body>
          <Body>Prix de la course : {formatEuros(ride.prix)}</Body>
          <Body>Votre part : {formatCents(ride.driverShareCents)}</Body>
        </Card>
        <Body muted>L'adresse exacte et le téléphone du client s'affichent après l'acceptation.</Body>
        <ErrorText>{error}</ErrorText>
        <View style={{ gap: 12 }}>
          {options.includes("accept") ? <Button label="Accepter la course" onPress={() => confirmAndRun("accept")} loading={busy} /> : null}
          {options.includes("hide") ? (
            <Button
              label="Masquer cette course"
              variant="secondary"
              disabled={busy || !hiddenRides.loaded}
              onPress={() => {
                hiddenRides.hide(ride.id);
                leave("/");
              }}
            />
          ) : null}
        </View>
      </Screen>
    );
  }

  const ride: ActiveRide = state.ride;
  const options = availableOptions("active", ride.status, rideStep(ride));
  const target = navigationTarget(ride);
  const phone = telUrl(ride.phone);
  return (
    <Screen>
      <Title>Course</Title>
      <LocationBanner />
      <Card>
        <Chip label={rideStepLabel(ride) ?? rideStatusLabel(ride.status)} tone={ride.status === "in_progress" ? "success" : "warning"} />
        <Body muted>Départ</Body>
        <Heading>{ride.depart || "Adresse non précisée"}</Heading>
        <Body muted>Arrivée</Body>
        <Heading>{ride.arrivee || "Adresse non précisée"}</Heading>
        <Body>{formatRideDate(ride.reservationDate)}</Body>
        <Body muted>{[formatDistance(ride.distance), formatDuration(ride.duree)].filter(Boolean).join(" · ")}</Body>
        <Body>Votre part : {formatCents(ride.driverShareCents)}</Body>
      </Card>
      <Card>
        <Heading>Client</Heading>
        {ride.name ? <Body>{ride.name}</Body> : null}
        {phone ? <Button label={`Appeler ${ride.phone}`} variant="secondary" onPress={() => openUrl(phone)} /> : <Body muted>Téléphone non renseigné.</Body>}
        {ride.notes ? <Body muted>Notes : {ride.notes}</Body> : null}
      </Card>
      {options.includes("navigate") && target ? (
        <Card>
          <Heading>Itinéraire vers l'{target.label === "Arrivée" ? "arrivée" : "adresse de départ"}</Heading>
          <Body muted>{target.address}</Body>
          <Button label="Ouvrir dans Waze" variant="secondary" onPress={() => openUrl(wazeUrl(target.address))} />
          <Button label="Ouvrir dans Google Maps" variant="secondary" onPress={() => openUrl(googleMapsUrl(target.address))} />
        </Card>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <View style={{ gap: 12 }}>
        {options.includes("en_route") ? <Button label="Partir vers le client" onPress={() => confirmAndRun("en_route")} loading={busy} /> : null}
        {options.includes("arrived") ? <Button label="Je suis arrivé" onPress={() => confirmAndRun("arrived")} loading={busy} /> : null}
        {options.includes("start") ? <Button label="Démarrer la course" onPress={() => confirmAndRun("start")} loading={busy} /> : null}
        {options.includes("complete") ? <Button label="Terminer la course" onPress={() => confirmAndRun("complete")} loading={busy} /> : null}
        {options.includes("release") ? (
          releasing ? (
            <View style={{ gap: 12 }}>
              <Field
                label="Motif de la libération (obligatoire)"
                value={reason}
                onChangeText={setReason}
                maxLength={RELEASE_REASON_MAX}
                multiline
                style={{ minHeight: 90, textAlignVertical: "top" }}
              />
              <Button label="Confirmer la libération" variant="danger" onPress={submitRelease} loading={busy} />
              <Button label="Annuler" variant="link" disabled={busy} onPress={() => { setReleasing(false); setError(null); }} />
            </View>
          ) : (
            <Button label="Libérer la course" variant="danger" disabled={busy} onPress={() => setReleasing(true)} />
          )
        ) : null}
      </View>
    </Screen>
  );
}
