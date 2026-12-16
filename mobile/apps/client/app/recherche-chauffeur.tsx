import { Redirect, useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { BigButton } from "../src/components/BigButton";
import { getLastBooking } from "../src/payment/lastBooking";
import { Body, Screen, Title } from "../src/ui";

// Provisoire (M4e : suivi de la course). La réservation existe côté serveur, rien n'est débité avant la course.
export default function RechercheChauffeur() {
  const router = useRouter();
  const booking = getLastBooking();
  if (!booking) return <Redirect href="/" />;
  return (
    <Screen>
      <View style={styles.box}>
        <Title>Recherche d'un chauffeur</Title>
        <Body>Votre course {booking.reservationId} est enregistrée. Nous vous prévenons dès qu'un chauffeur l'accepte.</Body>
        <BigButton label="Retour à l'accueil" onPress={() => router.replace("/")} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ box: { gap: 16, paddingTop: 24 } });
