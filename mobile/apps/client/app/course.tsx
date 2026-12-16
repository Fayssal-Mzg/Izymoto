import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, Share, StyleSheet, Text, View } from "react-native";
import { Redirect, Stack, useLocalSearchParams, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getFirebaseAuth } from "@izymoto/shared";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { clientApi } from "../src/api/instance";
import { describeApiError } from "../src/api/errors";
import { BigButton } from "../src/components/BigButton";
import { BottomSheet } from "../src/components/BottomSheet";
import { DriverCard } from "../src/components/DriverCard";
import { RatingPanel } from "../src/components/RatingPanel";
import { RideMap } from "../src/components/RideMap";
import { clearLastBooking } from "../src/payment/lastBooking";
import { canReceipt, canRate } from "../src/ride/history";
import { receiptHref } from "../src/ride/links";
import { CANCEL_IDLE, cancelReducer, classifyCancelError, confirmLabel, confirmText } from "../src/ride/cancelFlow";
import {
  etaText,
  finalAmountLabel,
  isRideId,
  isShareable,
  isTerminal,
  phaseSubtitle,
  phaseTitle,
  showsCancel,
  showsDriver,
  type RideView,
} from "../src/ride/ride";
import { createShareStore, shareErrorMessage, shareMessage } from "../src/ride/share";
import { useRide } from "../src/ride/useRide";
import { SUPPORT_PHONE_TEL } from "../src/constants";
import { colors, radius, spacing, TOUCH_MIN } from "../src/theme";

const SHEET_HEIGHT_ESTIMATE = 330;

// Écran de la course (M4e) : carte plein écran + feuille du bas pilotée par le statut du serveur (recherche d'un
// chauffeur -> chauffeur en route -> arrivé -> en course -> terminée / annulée). L'identifiant vient de la route
// interne ou d'une notification ; il est validé, et le serveur ne renvoie que les courses du compte (404 sinon).
// Aucun prix ni statut calculé ici ; ouvrir cet écran ne déclenche jamais d'action.
export default function Course() {
  const { id, cancel } = useLocalSearchParams<{ id?: string; cancel?: string }>();
  if (!isRideId(id)) return <Redirect href="/" />;
  return <CourseScreen id={id} openCancelPanel={cancel === "1"} />;
}

function CourseScreen({ id, openCancelPanel }: { id: string; openCancelPanel: boolean }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { view, error, fatal, loading, refresh } = useRide(id);
  const [now, setNow] = useState(() => Date.now());
  const [cancel, dispatch] = useReducer(cancelReducer, CANCEL_IDLE);
  const [sharing, setSharing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Heure d'arrivée : le serveur donne l'instant estimé, l'écran recalcule seulement « dans N min ».
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (view && isTerminal(view.status)) clearLastBooking();
  }, [view]);

  const goHome = () => router.replace("/");

  const openCancel = useCallback(() => {
    dispatch({ type: "open" });
    clientApi
      .cancelPreview(id)
      .then((quote) => dispatch({ type: "quote", quote }))
      .catch((e: unknown) => dispatch({ type: "failure", failure: classifyCancelError(e) }));
  }, [id]);

  // « Annuler » depuis Mes courses (M4f) : ouvre seulement le panneau d'aperçu des frais ; l'annulation exige la confirmation.
  const autoOpened = useRef(false);
  useEffect(() => {
    if (openCancelPanel && view && showsCancel(view.status) && !autoOpened.current) {
      autoOpened.current = true;
      openCancel();
    }
  }, [openCancelPanel, view, openCancel]);

  const submitting = useRef(false);
  const confirmCancel = useCallback(() => {
    if (cancel.step !== "confirm" && cancel.step !== "retry") return;
    // Double appui : le garde est synchrone (l'état React n'est pas encore à jour au deuxième appui).
    if (submitting.current) return;
    submitting.current = true;
    const fee = cancel.quote.feeCents;
    dispatch({ type: "submit" });
    clientApi
      .cancelRide(id, fee)
      .then(() => {
        submitting.current = false;
        dispatch({ type: "done" });
        refresh();
      })
      .catch((e: unknown) => {
        submitting.current = false;
        const failure = classifyCancelError(e);
        dispatch({ type: "failure", failure });
        // Plus annulable (démarrée, déjà annulée) : relire la course pour afficher son vrai état.
        if (failure.kind === "not_cancellable") refresh();
      });
  }, [cancel, id, refresh]);

  const shareRide = useCallback(async () => {
    if (sharing) return;
    setSharing(true);
    setNotice(null);
    try {
      const link = await clientApi.shareRide(id);
      const uid = getFirebaseAuth().currentUser?.uid;
      if (uid) await createShareStore(AsyncStorage, uid).remember(link.token, id).catch(() => undefined);
      await Share.share({ message: shareMessage(link.url) });
    } catch (e) {
      setNotice(shareErrorMessage(e));
    } finally {
      setSharing(false);
    }
  }, [id, sharing]);

  const call = (phone: string) => {
    void Linking.openURL(`tel:${phone}`).catch(() => setNotice("L'appel n'a pas pu être lancé."));
  };

  if (!view) {
    return (
      <View style={[styles.root, styles.center]}>
        <Stack.Screen options={{ headerShown: false }} />
        {loading ? (
          <ActivityIndicator size="large" color={colors.navy} />
        ) : (
          <View style={[styles.errorBox, { paddingBottom: Math.max(insets.bottom, spacing.lg) }]}>
            <Text style={styles.title}>{fatal ? "Course introuvable" : "Connexion impossible"}</Text>
            <Text style={styles.body}>{error ?? "Cette course n'est pas disponible."}</Text>
            {fatal ? null : <BigButton label="Réessayer" onPress={refresh} />}
            <BigButton label="Retour à l'accueil" onPress={goHome} />
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ headerShown: false }} />
      <RideMap view={view} bottomPadding={SHEET_HEIGHT_ESTIMATE} />
      <BottomSheet>
        {cancel.step !== "idle" ? (
          <CancelPanel state={cancel} onConfirm={confirmCancel} onClose={() => dispatch({ type: "close" })} onSupport={() => void Linking.openURL(`tel:${SUPPORT_PHONE_TEL}`)} />
        ) : (
          <RideSheet
            view={view}
            now={now}
            error={error}
            notice={notice}
            sharing={sharing}
            onCancel={openCancel}
            onShare={() => void shareRide()}
            onCall={call}
            onHome={goHome}
            onReceipt={() => router.push(receiptHref(view.id) as never)}
          />
        )}
      </BottomSheet>
    </View>
  );
}

function RideSheet(props: {
  view: RideView;
  now: number;
  error: string | null;
  notice: string | null;
  sharing: boolean;
  onCancel: () => void;
  onShare: () => void;
  onCall: (phone: string) => void;
  onHome: () => void;
  onReceipt: () => void;
}) {
  const { view, now, error, notice, sharing } = props;
  // Note (M4f) : proposée à la fin d'une course non notée ; une fois affichée, la feuille reste jusqu'à « Passer » ou la fin de l'invitation.
  const [ratingOver, setRatingOver] = useState(false);
  const ratingShown = useRef(false);
  if (view.status === "completed" && canRate(view) && !ratingOver) ratingShown.current = true;
  const rating = ratingShown.current && !ratingOver;
  const terminal = isTerminal(view.status);
  const subtitle = phaseSubtitle(view);
  const eta = view.tracking ? etaText(view.tracking.eta, now) : null;
  const phone = view.driver?.phone ?? null;
  const amount = view.status === "completed" ? finalAmountLabel(view) : null;
  return (
    <View style={styles.sheetBody}>
      <Text style={styles.title} accessibilityRole="header">
        {phaseTitle(view)}
      </Text>
      {view.status === "searching" ? <ActivityIndicator color={colors.navy} style={styles.spinner} /> : null}
      {subtitle ? <Text style={styles.body}>{subtitle}</Text> : null}
      {eta && !terminal ? <Text style={styles.eta}>{eta}</Text> : null}
      {view.tracking?.position?.stale ? <Text style={styles.muted}>Position du chauffeur en attente de mise à jour.</Text> : null}
      {amount ? <Text style={styles.body}>Montant : {amount}</Text> : null}
      {showsDriver(view) && view.driver ? <DriverCard driver={view.driver} /> : null}
      {error && !terminal ? <Text style={styles.warning}>{error}</Text> : null}
      {notice ? <Text style={styles.warning}>{notice}</Text> : null}

      {rating ? <RatingPanel rideId={view.id} onFinished={() => setRatingOver(true)} /> : null}

      {terminal && !rating ? (
        <BigButton label="Retour à l'accueil" onPress={props.onHome} />
      ) : terminal ? null : phone ? (
        <BigButton label={`Appeler ${view.driver?.firstName || "le chauffeur"}`} onPress={() => props.onCall(phone)} />
      ) : isShareable(view.status) ? (
        <BigButton label="Partager le trajet" onPress={props.onShare} loading={sharing} />
      ) : null}

      {terminal && !rating && canReceipt(view) ? <LinkAction label="Voir le reçu" onPress={props.onReceipt} /> : null}

      {!terminal ? (
        <View style={styles.secondaryRow}>
          {phone && isShareable(view.status) ? (
            <LinkAction label="Partager le trajet" onPress={props.onShare} disabled={sharing} />
          ) : null}
          {showsCancel(view.status) ? <LinkAction label="Annuler la course" danger onPress={props.onCancel} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function CancelPanel({
  state,
  onConfirm,
  onClose,
  onSupport,
}: {
  state: ReturnType<typeof cancelReducer>;
  onConfirm: () => void;
  onClose: () => void;
  onSupport: () => void;
}) {
  return (
    <View style={styles.sheetBody}>
      <Text style={styles.title} accessibilityRole="header">
        Annuler la course ?
      </Text>
      {state.step === "loading" ? <ActivityIndicator color={colors.navy} style={styles.spinner} /> : null}
      {state.step === "confirm" ? (
        <>
          {state.note ? <Text style={styles.warning}>{state.note}</Text> : null}
          <Text style={styles.body}>{confirmText(state.quote)}</Text>
          <BigButton label={confirmLabel(state.quote)} onPress={onConfirm} />
          <LinkAction label="Garder ma course" onPress={onClose} />
        </>
      ) : null}
      {state.step === "submitting" ? (
        <>
          <Text style={styles.body}>{confirmText(state.quote)}</Text>
          <BigButton label="Annulation en cours…" onPress={() => undefined} loading />
        </>
      ) : null}
      {state.step === "retry" ? (
        <>
          <Text style={styles.warning}>{state.message}</Text>
          <BigButton label="Réessayer" onPress={onConfirm} />
          <LinkAction label="Fermer" onPress={onClose} />
        </>
      ) : null}
      {state.step === "support" ? (
        <>
          <Text style={styles.body}>{state.message}</Text>
          <BigButton label="Appeler Izymoto" onPress={onSupport} />
          <LinkAction label="Fermer" onPress={onClose} />
        </>
      ) : null}
      {state.step === "error" ? (
        <>
          <Text style={styles.warning}>{state.message}</Text>
          <BigButton label="Fermer" onPress={onClose} />
        </>
      ) : null}
    </View>
  );
}

function LinkAction({ label, onPress, danger, disabled }: { label: string; onPress: () => void; danger?: boolean; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.link, (pressed || disabled) && { opacity: 0.6 }]}>
      <Text style={[styles.linkText, danger && { color: colors.danger }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.cream },
  center: { alignItems: "center", justifyContent: "center" },
  errorBox: { width: "100%", paddingHorizontal: spacing.lg, gap: spacing.md },
  sheetBody: { gap: spacing.md },
  title: { fontSize: 22, fontWeight: "700", color: colors.navy },
  body: { fontSize: 16, lineHeight: 23, color: colors.text },
  muted: { fontSize: 14, color: colors.muted },
  eta: { fontSize: 17, fontWeight: "600", color: colors.navy },
  warning: { fontSize: 14, lineHeight: 20, color: colors.danger },
  spinner: { alignSelf: "flex-start" },
  secondaryRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  link: { minHeight: TOUCH_MIN, justifyContent: "center", paddingHorizontal: spacing.xs, borderRadius: radius.sm },
  linkText: { fontSize: 16, fontWeight: "600", color: colors.navy, textAlign: "center" },
});
