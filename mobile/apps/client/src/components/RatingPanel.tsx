import { useCallback, useReducer, useRef } from "react";
import { Linking, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { clientApi } from "../api/instance";
import { MAX_COMMENT, RATING_IDLE, ratingReducer, starLabel } from "../ride/rating";
import { BigButton } from "./BigButton";
import { TOUCH_MIN, colors, radius, spacing } from "../theme";

// Note de la course (M4f) : 5 étoiles, commentaire facultatif, « Envoyer » (un seul gros bouton) ou « Passer ».
// Après 5 étoiles seulement : invitation à laisser un avis Google (le lien vient du serveur). Aucune moyenne, aucun
// calcul : le serveur enregistre la note, une seule par course.
export function RatingPanel({ rideId, onFinished, onRated }: { rideId: string; onFinished: () => void; onRated?: () => void }) {
  const [state, dispatch] = useReducer(ratingReducer, RATING_IDLE);
  const sending = useRef(false);

  const submit = useCallback(async () => {
    if (state.step !== "idle" || state.stars < 1 || sending.current) return;
    // Double appui : le garde est synchrone (l'état React n'est pas encore à jour au deuxième appui).
    sending.current = true;
    const { stars, comment } = state;
    dispatch({ type: "submit" });
    try {
      const result = await clientApi.rateRide(rideId, stars, comment);
      const configUrl = stars === 5 && result.suggestGoogleReview && !result.googleReviewUrl ? await clientApi.googleReviewUrl().catch(() => null) : null;
      dispatch({ type: "success", result, configUrl });
      onRated?.();
    } catch (error) {
      dispatch({ type: "failure", error });
      if (error && typeof error === "object" && (error as { code?: unknown }).code === "already_rated") onRated?.();
    } finally {
      sending.current = false;
    }
  }, [state, rideId, onRated]);

  if (state.step === "skipped") return null;

  if (state.step === "done") {
    return (
      <View style={styles.box}>
        <Text style={styles.title} accessibilityRole="header">
          {state.already ? "Course déjà notée" : "Merci pour votre note !"}
        </Text>
        {state.reviewUrl ? (
          <>
            <Text style={styles.body}>Votre avis compte : partagez-le sur Google, ça prend 30 secondes.</Text>
            <BigButton label="Laisser un avis Google" onPress={() => void Linking.openURL(state.reviewUrl as string).catch(() => undefined)} />
            <LinkAction label="Plus tard" onPress={onFinished} />
          </>
        ) : (
          <LinkAction label="Continuer" onPress={onFinished} />
        )}
      </View>
    );
  }

  const busy = state.step === "submitting";
  return (
    <View style={styles.box}>
      <Text style={styles.title} accessibilityRole="header">
        Comment s'est passée votre course ?
      </Text>
      <View style={styles.stars} accessibilityRole="radiogroup">
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable
            key={n}
            accessibilityRole="radio"
            accessibilityLabel={starLabel(n)}
            accessibilityState={{ selected: state.stars === n, disabled: busy }}
            disabled={busy}
            onPress={() => dispatch({ type: "pick", stars: n })}
            style={styles.starHit}
          >
            <Text style={[styles.star, n <= state.stars ? styles.starOn : styles.starOff]}>{n <= state.stars ? "★" : "☆"}</Text>
          </Pressable>
        ))}
      </View>
      {state.stars > 0 ? (
        <TextInput
          accessibilityLabel="Commentaire facultatif"
          placeholder="Un commentaire ? (facultatif)"
          placeholderTextColor={colors.muted}
          value={state.comment}
          onChangeText={(text) => dispatch({ type: "comment", text })}
          editable={!busy}
          multiline
          maxLength={MAX_COMMENT}
          style={styles.input}
        />
      ) : null}
      {state.step === "idle" && state.message ? <Text style={styles.warning}>{state.message}</Text> : null}
      <BigButton label="Envoyer" onPress={() => void submit()} disabled={state.stars < 1} loading={busy} />
      <LinkAction
        label="Passer"
        disabled={busy}
        onPress={() => {
          dispatch({ type: "skip" });
          onFinished();
        }}
      />
    </View>
  );
}

function LinkAction({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.link, (pressed || disabled) && { opacity: 0.6 }]}>
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.md },
  title: { fontSize: 20, fontWeight: "700", color: colors.navy },
  body: { fontSize: 16, lineHeight: 23, color: colors.text },
  stars: { flexDirection: "row", justifyContent: "space-between" },
  starHit: { minWidth: TOUCH_MIN, minHeight: TOUCH_MIN, alignItems: "center", justifyContent: "center" },
  star: { fontSize: 40, lineHeight: 46 },
  starOn: { color: colors.navy },
  starOff: { color: colors.muted },
  input: {
    minHeight: 72,
    maxHeight: 120,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: 16,
    color: colors.text,
    textAlignVertical: "top",
  },
  warning: { fontSize: 14, lineHeight: 20, color: colors.danger },
  link: { minHeight: TOUCH_MIN, justifyContent: "center", borderRadius: radius.sm },
  linkText: { fontSize: 16, fontWeight: "600", color: colors.navy, textAlign: "center" },
});
