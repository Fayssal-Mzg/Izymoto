import { useCallback, useEffect, useRef, useState } from "react";
import { Share, StyleSheet, Text, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { clientApi } from "../src/api/instance";
import { ClientApiError, describeApiError } from "../src/api/errors";
import { formatRideDate } from "../src/ride/history";
import { paymentMethodLabel, receiptErrorMessage, receiptText, receiptTitle, type Receipt } from "../src/ride/receipt";
import { isRideId } from "../src/ride/ride";
import { formatCents } from "../src/trip/format";
import { Body, Button, Card, ErrorText, Heading, Loading, Screen, Title } from "../src/ui";
import { colors, spacing } from "../src/theme";

// Reçu de course (M4f, D-032) : un reçu, jamais une facture. Toutes les données viennent du serveur ; « Partager »
// envoie un texte par le partage du système.
export default function Recu() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  if (!isRideId(id)) return <Redirect href="/mes-courses" />;
  return <ReceiptScreen id={id} />;
}

function ReceiptScreen({ id }: { id: string }) {
  const router = useRouter();
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    setError(null);
    try {
      const next = await clientApi.receipt(id);
      if (alive.current) setReceipt(next);
    } catch (e) {
      if (!alive.current) return;
      const notAvailable = e instanceof ClientApiError && (e.status === 404 || e.status === 409);
      setRetryable(!notAvailable);
      setError(receiptErrorMessage(e) ?? describeApiError(e));
    }
  }, [id]);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  if (!receipt) {
    if (!error) return <Loading />;
    return (
      <Screen>
        <Title>Reçu</Title>
        <Body>{error}</Body>
        {retryable ? <Button label="Réessayer" onPress={() => void load()} /> : null}
        <Button label="Retour" variant="secondary" onPress={() => router.back()} />
      </Screen>
    );
  }

  const share = async () => {
    setNotice(null);
    try {
      await Share.share({ message: receiptText(receipt) });
    } catch {
      setNotice("Le partage n'a pas pu être lancé.");
    }
  };

  return (
    <Screen>
      <Title>{receiptTitle(receipt)}</Title>
      <Card>
        <Line label="Course" value={receipt.reservationId || receipt.rideId.slice(0, 8)} />
        {receipt.date ? <Line label="Date" value={formatRideDate(receipt.date)} /> : null}
        {receipt.depart ? <Line label="Départ" value={receipt.depart} /> : null}
        {receipt.arrivee ? <Line label="Arrivée" value={receipt.arrivee} /> : null}
        {receipt.driverFirstName ? <Line label="Chauffeur" value={receipt.driverFirstName} /> : null}
        <Line label="Paiement" value={paymentMethodLabel(receipt.paymentMethod)} />
      </Card>
      <Card>
        <Heading>Montant TTC</Heading>
        <Text style={styles.amount}>{formatCents(receipt.amountCents)}</Text>
      </Card>
      <Body muted>
        {[receipt.issuer.name, receipt.issuer.address, receipt.issuer.email].filter(Boolean).join(" · ")}
      </Body>
      <Body muted>Ce reçu n'est pas une facture.</Body>
      <ErrorText>{notice}</ErrorText>
      <View style={styles.actions}>
        <Button label="Partager" onPress={() => void share()} />
        <Button label="Retour" variant="link" onPress={() => router.back()} />
      </View>
    </Screen>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.line}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  line: { gap: 2 },
  label: { fontSize: 13, fontWeight: "600", color: colors.muted },
  value: { fontSize: 16, color: colors.text },
  amount: { fontSize: 30, fontWeight: "700", color: colors.navy },
  actions: { gap: spacing.md },
});
