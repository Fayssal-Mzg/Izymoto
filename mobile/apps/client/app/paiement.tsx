import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { clientApi } from "../src/api/instance";
import { BigButton } from "../src/components/BigButton";
import { finalizePending } from "../src/payment/finalize";
import { setLastBooking } from "../src/payment/lastBooking";
import { courseHref } from "../src/ride/links";
import { isRideId } from "../src/ride/ride";
import { pendingStoreForCurrentUser } from "../src/payment/useCheckout";
import { clearDraft } from "../src/trip/draft";
import { Body, Screen, Title, colors } from "../src/ui";

// Confirmation de la course (M4d) : après la PaymentSheet, demande au serveur de créer la réservation (`finalize`,
// idempotent). En cas de coupure, « Réessayer » ; la même finalisation est relancée au lancement suivant de l'appli.
export default function Paiement() {
  const router = useRouter();
  const running = useRef(false);
  const [state, setState] = useState<{ kind: "working" } | { kind: "retry"; message: string } | { kind: "dropped"; message: string }>({ kind: "working" });

  const run = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setState({ kind: "working" });
    try {
      const store = pendingStoreForCurrentUser();
      if (!store) return router.replace("/");
      const result = await finalizePending(
        { readPending: () => store.read(), clearPending: () => store.clear(), finalize: (id) => clientApi.finalizeOrder(id) },
        "afterPayment"
      );
      if (result.kind === "done") {
        setLastBooking(result.reservationId);
        clearDraft();
        router.replace((isRideId(result.bookingId) ? courseHref(result.bookingId) : "/") as never);
      } else if (result.kind === "none") {
        router.replace("/");
      } else if (result.kind === "retry") {
        setState({ kind: "retry", message: result.message });
      } else if (result.message) {
        setState({ kind: "dropped", message: result.message });
      } else {
        router.replace("/");
      }
    } finally {
      running.current = false;
    }
  }, [router]);

  useEffect(() => {
    void run();
  }, [run]);

  return (
    <Screen>
      <View style={styles.box}>
        <Title>Confirmation de votre course</Title>
        {state.kind === "working" ? (
          <>
            <ActivityIndicator size="large" color={colors.navy} />
            <Body muted>Un instant, nous confirmons votre course.</Body>
          </>
        ) : (
          <>
            <Body>{state.message}</Body>
            {state.kind === "retry" ? <BigButton label="Réessayer" onPress={() => void run()} /> : <BigButton label="Retour à l'accueil" onPress={() => router.replace("/")} />}
          </>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({ box: { gap: 16, paddingTop: 24 } });
