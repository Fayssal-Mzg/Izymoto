import { Redirect, useLocalSearchParams } from "expo-router";
import { isValidBookingId } from "@izymoto/shared";
import { Body, Screen, Title } from "../../src/ui";

// Détail d'une course : écran d'attente en M1 (M3). Le `bookingId` vient d'un lien ou d'une
// notification : il est validé ici, n'accorde aucun droit et ne déclenche aucune action.
export default function CourseDetail() {
  const { bookingId } = useLocalSearchParams<{ bookingId?: string }>();
  if (!isValidBookingId(bookingId)) return <Redirect href="/" />;
  return (
    <Screen>
      <Title>Détail de la course</Title>
      <Body>Le détail des courses arrive bientôt dans l'appli.</Body>
      <Body muted>Référence : {bookingId}</Body>
    </Screen>
  );
}
