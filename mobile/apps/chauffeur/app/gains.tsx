import { useEffect, useMemo, useState } from "react";
import { AppState, Text, View } from "react-native";
import { useRouter } from "expo-router";
import {
  EARNINGS_DISCLAIMER,
  EARNING_STATE_LABELS,
  earningsFor,
  formatCents,
  formatEuros,
  formatRideDate,
  periodBounds,
  spokenEuros,
  type EarningLine,
  type PeriodKind,
} from "@izymoto/shared";
import { useDriverPayoutAccount, useHistoryRides } from "../src/hooks";
import { useSession } from "../src/session";
import { Body, Button, Card, Chip, ErrorText, Heading, Loading, Screen, Title, colors } from "../src/ui";

// Mes gains (lot M3e) : gains ESTIMÉS par semaine ou par mois, à partir de la part chauffeur écrite par le
// serveur (`driverShareCents`). Aucune écriture, aucun calcul de commission ; le montant versé fait foi.
export default function Gains() {
  const { session } = useSession();
  if (session.status !== "ready") return <Loading />;
  return <Content uid={session.user.uid} />;
}

const TONES = { collected: "success", pending: "warning", notCounted: "neutral", paymentUnknown: "neutral", unknownAmount: "neutral" } as const;

function Content({ uid }: { uid: string }) {
  const router = useRouter();
  const { rides, loading, error } = useHistoryRides(uid);
  const payout = useDriverPayoutAccount(uid);
  const [kind, setKind] = useState<PeriodKind>("week");
  const [offset, setOffset] = useState(0);
  // Heure de référence rafraîchie au retour au premier plan (application restée ouverte après minuit).
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") setNow(new Date());
    });
    return () => sub.remove();
  }, []);

  const bounds = useMemo(() => periodBounds(kind, offset, now), [kind, offset, now]);
  const earnings = useMemo(() => earningsFor(rides, bounds), [rides, bounds]);
  const choose = (next: PeriodKind) => {
    setKind(next);
    setOffset(0);
  };

  return (
    <Screen>
      <Title>Mes gains</Title>
      <Body muted>{EARNINGS_DISCLAIMER}</Body>
      <ErrorText>{error}</ErrorText>

      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Button label="Semaine" variant={kind === "week" ? "primary" : "secondary"} onPress={() => choose("week")} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Mois" variant={kind === "month" ? "primary" : "secondary"} onPress={() => choose("month")} />
        </View>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ width: 56 }}>
          <Button label="‹" variant="secondary" onPress={() => setOffset((o) => o - 1)} />
        </View>
        <View style={{ flex: 1, alignItems: "center" }}>
          <Heading>{bounds.label}</Heading>
        </View>
        <View style={{ width: 56 }}>
          <Button label="›" variant="secondary" disabled={offset >= 0} onPress={() => setOffset((o) => Math.min(0, o + 1))} />
        </View>
      </View>

      <Card>
        <Body muted>Gains estimés</Body>
        <Text
          accessibilityLabel={`Gains estimés : ${spokenEuros(earnings.totalCents)}`}
          style={{ fontSize: 32, fontWeight: "700", color: colors.navy }}
        >
          {formatCents(earnings.totalCents)}
        </Text>
        <Text accessibilityLabel={`dont ${spokenEuros(earnings.collectedCents)} encaissés`} style={{ fontSize: 15, color: colors.text }}>
          dont encaissés {formatCents(earnings.collectedCents)}
        </Text>
        <Text accessibilityLabel={`${spokenEuros(earnings.pendingCents)} en attente d'encaissement`} style={{ fontSize: 15, color: colors.text }}>
          en attente d'encaissement {formatCents(earnings.pendingCents)}
        </Text>
        <Body muted>
          {earnings.countedRides} course{earnings.countedRides > 1 ? "s" : ""} comptée{earnings.countedRides > 1 ? "s" : ""}
        </Body>
      </Card>

      <View style={{ gap: 12 }}>
        <Heading>Courses de la période</Heading>
        {loading ? <Body muted>Chargement…</Body> : null}
        {!loading && !error && earnings.counted.length === 0 ? <Body muted>Aucune course terminée sur cette période.</Body> : null}
        {earnings.counted.map((line) => (
          <EarningRow key={line.ride.id} line={line} />
        ))}
      </View>

      <Card>
        <Heading>Compte de versement</Heading>
        {payout.loading ? <Body muted>Chargement…</Body> : null}
        {payout.error ? <ErrorText>Impossible de charger votre compte de versement pour le moment.</ErrorText> : null}
        {!payout.loading && !payout.error ? (
          <Text
            accessibilityLabel={payout.account?.ibanMasked ? `IBAN ${payout.account.ibanMasked.replace(/•+/g, "masqué")}` : "IBAN non renseigné"}
            style={{ fontSize: 16, fontWeight: "600", color: colors.text }}
          >
            {payout.account?.ibanMasked ?? "Non renseigné"}
          </Text>
        ) : null}
        <Body muted>Pour modifier vos coordonnées bancaires, contactez Izymoto.</Body>
        <Button label="Contacter Izymoto" variant="secondary" onPress={() => router.push("/aide")} />
      </Card>
    </Screen>
  );
}

function EarningRow({ line }: { line: EarningLine }) {
  const { ride, state } = line;
  const shown = state === "collected" || state === "pending";
  return (
    <Card>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
        <View style={{ flex: 1, gap: 6 }}>
          <Chip label={EARNING_STATE_LABELS[state]} tone={TONES[state]} />
          <Text style={{ fontSize: 16, fontWeight: "600", color: colors.text }}>
            {ride.departZone || "Zone non précisée"} vers {ride.arriveeZone || "Zone non précisée"}
          </Text>
          <Body muted>{`${formatRideDate(line.date)} · Réf. ${ride.reservationId}`}</Body>
          <Body muted>{`Prix ${formatEuros(ride.prix)}`}</Body>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <Text style={{ fontSize: 12, color: colors.muted }}>Votre part</Text>
          <Text
            accessibilityLabel={`Votre part : ${spokenEuros(ride.driverShareCents)}${shown ? "" : ", non comptée"}`}
            style={{ fontSize: 20, fontWeight: "700", color: shown ? "#1B7F63" : colors.muted }}
          >
            {formatCents(ride.driverShareCents)}
          </Text>
        </View>
      </View>
    </Card>
  );
}
