import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { Redirect, useRouter } from "expo-router";
import type { TripPoint } from "../src/api/types";
import { BigButton } from "../src/components/BigButton";
import { BottomSheet } from "../src/components/BottomSheet";
import { RouteMap } from "../src/components/RouteMap";
import { Segmented } from "../src/components/Segmented";
import { ShortcutChip } from "../src/components/ShortcutChip";
import { Stepper } from "../src/components/Stepper";
import { useCheckout } from "../src/payment/useCheckout";
import { draftReady } from "../src/trip/draft";
import { formatCents, formatDistance, formatDuration } from "../src/trip/format";
import { useDraft } from "../src/trip/hooks";
import { useQuote } from "../src/trip/useQuote";
import { MINUTE_STEP, clampLater, defaultLater, dayOptions, formatDay, formatTime, laterBounds, stepWall, validateLater, whenPayload, withDay } from "../src/trip/when";
import { useSession } from "../src/session";
import { colors, radius, spacing } from "../src/theme";

const MAX_NOTE = 500;
const MAX_LUGGAGE = 5;

// Proposition (M4c) : itinéraire, PRIX FERME calculé par le serveur, durée, « Maintenant / Plus tard », options
// repliées, un seul gros bouton. « Commander » demande l'empreinte au serveur puis ouvre la feuille de paiement Stripe (M4d).
// Aucun prix n'est calculé ici.
export default function Proposition() {
  const draft = useDraft();
  if (!draftReady(draft)) return <Redirect href="/recherche" />;
  return <PropositionScreen depart={draft.depart} arrivee={draft.arrivee} />;
}

function PropositionScreen({ depart, arrivee }: { depart: TripPoint; arrivee: TripPoint }) {
  const router = useRouter();
  const { session } = useSession();
  const phoneVerified = session.status === "ready" && session.gate.kind === "active" && session.gate.phoneVerified;
  const { height } = useWindowDimensions();
  const [mode, setMode] = useState<"now" | "later">("now");
  const [later, setLater] = useState<Date>(() => defaultLater(new Date()));
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [note, setNote] = useState("");
  const [luggage, setLuggage] = useState(0);
  const { start, busy: ordering } = useCheckout();
  const [orderError, setOrderError] = useState<string | null>(null);

  const laterError = mode === "later" ? validateLater(later, new Date()) : null;
  const when = useMemo(() => whenPayload(mode, mode === "later" ? clampLater(later, new Date()) : null), [mode, later]);
  const { quote, loading, error, errorCode, notice, setNotice, reload, isExpired } = useQuote(depart, arrivee, when);

  // Adresse refusée par le serveur (et position non renouvelable) : retour à la recherche.
  useEffect(() => {
    // `not_found` : course de « Recommander » devenue introuvable pour le serveur.
    if (errorCode === "invalid_address" || errorCode === "not_found") router.replace("/recherche");
  }, [errorCode, router]);

  // Affichage : adresse et coordonnées retenues par le serveur (celles du devis), sinon celles de la sélection.
  const shownDepart: TripPoint = quote?.depart ? { ...depart, ...quote.depart } : depart;
  const shownArrivee: TripPoint = quote?.arrivee ? { ...arrivee, ...quote.arrivee } : arrivee;

  const now = new Date();
  const bounds = laterBounds(now);
  const days = dayOptions(now);

  const order = async () => {
    if (!quote?.quoteId || !quote.price || ordering) return;
    setOrderError(null);
    // D-034 : pas de commande sans numéro vérifié par SMS. Le trajet (brouillon) est conservé ; retour ici après la vérification.
    if (!phoneVerified) {
      router.push("/verifier-telephone?retour=1");
      return;
    }
    if (isExpired()) {
      await reload(true);
      setNotice("Le prix a été recalculé. Vérifiez-le puis commandez.");
      return;
    }
    const result = await start({ quoteId: quote.quoteId, note: note.trim() || undefined, luggage, expectedTotalCents: quote.price.totalCents });
    if (!result) return; // un parcours est déjà en cours (double appui)
    switch (result.kind) {
      case "paid":
        router.push("/paiement");
        break;
      case "canceled":
        break;
      case "card_failed":
      case "error":
        setOrderError(result.message);
        break;
      case "price_changed": {
        // Nouveau devis, nouveau prix donné par le serveur : le client doit l'accepter de nouveau en appuyant sur « Commander ».
        await reload(true);
        setNotice(result.newTotalCents !== null ? `Le prix a changé : ${formatCents(result.newTotalCents)}. Vérifiez-le puis commandez.` : "Le prix a changé. Vérifiez le nouveau montant puis commandez.");
        break;
      }
      case "quote_stale":
        await reload(true);
        setNotice("Le prix a été recalculé. Vérifiez-le puis commandez.");
        break;
      case "phone_not_verified":
        router.push("/verifier-telephone?retour=1");
        break;
      case "invalid_address":
        router.replace("/recherche");
        break;
    }
  };

  const total = quote?.price?.totalCents;
  return (
    <View style={styles.root}>
      <RouteMap depart={shownDepart} arrivee={shownArrivee} polyline={quote?.route?.polyline ?? null} />
      <BottomSheet>
        <ScrollView style={{ maxHeight: height * 0.62 }} contentContainerStyle={{ gap: spacing.md }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <Pressable accessibilityRole="button" accessibilityLabel="Modifier le trajet" onPress={() => router.push("/recherche")}>
            <Text style={styles.route} numberOfLines={1}>{depart.name ?? shownDepart.address}</Text>
            <Text style={styles.route} numberOfLines={1}>→ {arrivee.name ?? shownArrivee.address}</Text>
          </Pressable>

          <Segmented
            options={[{ value: "now", label: "Maintenant" }, { value: "later", label: "Plus tard" }]}
            value={mode}
            onChange={setMode}
          />

          {mode === "later" ? (
            <View style={{ gap: spacing.sm }}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
                {days.map((day) => {
                  const on = day.getUTCFullYear() === later.getUTCFullYear() && day.getUTCMonth() === later.getUTCMonth() && day.getUTCDate() === later.getUTCDate();
                  return (
                    <View key={day.getTime()} style={on ? styles.dayOn : undefined}>
                      <ShortcutChip label={formatDay(day)} onPress={() => setLater(withDay(later, day, new Date()))} />
                    </View>
                  );
                })}
              </ScrollView>
              <Stepper label="Heure" value={formatTime(later)} onMinus={() => setLater(stepWall(later, -60, new Date()))} onPlus={() => setLater(stepWall(later, 60, new Date()))} minusDisabled={later.getTime() <= bounds.min.getTime()} plusDisabled={later.getTime() >= bounds.max.getTime()} />
              <Stepper label="Minutes" value={`${String(later.getUTCMinutes()).padStart(2, "0")}`} onMinus={() => setLater(stepWall(later, -MINUTE_STEP, new Date()))} onPlus={() => setLater(stepWall(later, MINUTE_STEP, new Date()))} minusDisabled={later.getTime() <= bounds.min.getTime()} plusDisabled={later.getTime() >= bounds.max.getTime()} />
              {laterError ? <Text style={styles.error}>{laterError}</Text> : null}
            </View>
          ) : null}

          {loading && !quote ? (
            <View style={styles.center}><ActivityIndicator color={colors.navy} /></View>
          ) : quote?.requiresDevis ? (
            <View style={{ gap: spacing.xs }}>
              <Text style={styles.devisTitle}>Ce trajet nécessite un devis personnalisé.</Text>
              <Text style={styles.small}>Contactez-nous : nous vous répondons rapidement.</Text>
            </View>
          ) : quote?.price && total !== undefined ? (
            <View style={{ gap: spacing.xs }}>
              <Text style={styles.price} accessibilityLabel={`Prix ferme ${formatCents(total)}`}>{formatCents(total)}</Text>
              <Text style={styles.small}>
                Prix ferme{quote.route ? ` · ${formatDuration(quote.route.durationSeconds)} · ${formatDistance(quote.route.distanceMeters)}` : ""}
              </Text>
              {quote.price.breakdown.length > 1
                ? quote.price.breakdown.map((line) => (
                    <View key={line.code} style={styles.line}>
                      <Text style={styles.small}>{line.label}</Text>
                      <Text style={styles.small}>{formatCents(line.amountCents)}</Text>
                    </View>
                  ))
                : null}
              {quote.deferredHold ? <Text style={styles.small}>Votre carte sera enregistrée ; l'empreinte sera posée quelques jours avant le départ.</Text> : null}
            </View>
          ) : null}

          {notice ? <Text style={styles.notice}>{notice}</Text> : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {orderError ? <Text style={styles.error}>{orderError}</Text> : null}
          {error && !loading ? <ShortcutChip label="Réessayer" onPress={() => void reload(false)} /> : null}

          {quote?.price ? (
            <View style={{ gap: spacing.sm }}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: optionsOpen }} onPress={() => setOptionsOpen((o) => !o)}>
                <Text style={styles.link}>{optionsOpen ? "Masquer les options" : "Options : bagages, note au chauffeur"}</Text>
              </Pressable>
              {optionsOpen ? (
                <View style={{ gap: spacing.sm }}>
                  <Stepper label="Bagages" value={String(luggage)} onMinus={() => setLuggage((n) => Math.max(0, n - 1))} onPlus={() => setLuggage((n) => Math.min(MAX_LUGGAGE, n + 1))} minusDisabled={luggage <= 0} plusDisabled={luggage >= MAX_LUGGAGE} />
                  <TextInput
                    accessibilityLabel="Note au chauffeur"
                    placeholder="Note au chauffeur (interphone, étage…)"
                    placeholderTextColor={colors.muted}
                    value={note}
                    onChangeText={(v) => setNote(v.slice(0, MAX_NOTE))}
                    multiline
                    style={styles.input}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
        </ScrollView>

        {quote?.requiresDevis ? (
          <BigButton label="Demander un devis" onPress={() => router.push("/aide")} />
        ) : (
          <BigButton label="Commander" onPress={() => void order()} loading={ordering} disabled={!quote?.price || loading || !!laterError} />
        )}
      </BottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.mapFallback },
  route: { fontSize: 15, fontWeight: "600", color: colors.navy },
  price: { fontSize: 44, fontWeight: "800", color: colors.navy },
  small: { fontSize: 14, color: colors.muted },
  line: { flexDirection: "row", justifyContent: "space-between" },
  center: { minHeight: 80, alignItems: "center", justifyContent: "center" },
  devisTitle: { fontSize: 18, fontWeight: "700", color: colors.navy },
  error: { fontSize: 14, color: colors.danger },
  notice: { fontSize: 14, color: colors.navy, backgroundColor: colors.mintSoft, borderRadius: radius.sm, padding: spacing.sm },
  link: { fontSize: 15, fontWeight: "600", color: colors.navy, textDecorationLine: "underline" },
  input: { minHeight: 72, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, padding: spacing.md, fontSize: 16, color: colors.text, textAlignVertical: "top" },
  dayOn: { borderRadius: radius.pill, borderWidth: 2, borderColor: colors.navy },
});
