import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { apiBaseUrlRaw, getFirebaseAuth } from "@izymoto/shared";
import { BigButton } from "../../src/components/BigButton";
import { createPoller } from "../../src/ride/poller";
import { courseHref } from "../../src/ride/links";
import { SHARE_TOKEN_RE, createShareStore, fetchPublicShare, type PublicShare } from "../../src/ride/share";
import { etaText } from "../../src/ride/ride";
import { Screen } from "../../src/ui";
import { colors, spacing } from "../../src/theme";

// Suivi d'un trajet partagé (lien universel /t/{jeton}, D-033). Si le lien est celui d'une course de ce compte
// (jeton créé depuis cet appareil), l'écran de la course s'ouvre ; sinon, vue publique du serveur (moto, plaque,
// prénom du chauffeur, étape, heure d'arrivée : jamais de nom, de téléphone ni d'adresse). Aucune action n'est
// déclenchée par le lien ; le jeton n'est jamais journalisé. Sondage 15 s tant que l'écran est affiché.
const PUBLIC_POLL_MS = 15_000;

export default function Suivi() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  if (typeof token !== "string" || !SHARE_TOKEN_RE.test(token)) return <Redirect href="/" />;
  return <SuiviScreen token={token} />;
}

function SuiviScreen({ token }: { token: string }) {
  const router = useRouter();
  const [share, setShare] = useState<PublicShare | null>(null);
  const [dead, setDead] = useState(false);
  const [checked, setChecked] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Mon propre lien ? -> écran de ma course.
  useEffect(() => {
    let cancelled = false;
    const uid = getFirebaseAuth().currentUser?.uid;
    const lookup = uid ? createShareStore(AsyncStorage, uid).rideFor(token) : Promise.resolve(null);
    void lookup.then((rideId) => {
      if (cancelled) return;
      if (rideId) router.replace(courseHref(rideId) as never);
      else setChecked(true);
    });
    return () => {
      cancelled = true;
    };
  }, [token, router]);

  useEffect(() => {
    if (!checked) return;
    const poller = createPoller<PublicShare>({
      fetch: () => fetchPublicShare(apiBaseUrlRaw, token),
      onData: (value) => setShare(value),
      onError: (_e, fatal) => {
        if (fatal) setDead(true);
      },
      isDone: () => false,
      intervalMs: PUBLIC_POLL_MS,
    });
    poller.start();
    const clock = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      poller.stop();
      clearInterval(clock);
    };
  }, [checked, token]);

  const home = useCallback(() => router.replace("/"), [router]);
  const eta = share?.etaAt ? etaText({ arrivalAt: share.etaAt, approximate: share.etaApproximate, phase: "generic" }, now) : null;

  return (
    <Screen>
      <View style={styles.box}>
        {dead ? (
          <>
            <Text style={styles.title}>Lien indisponible</Text>
            <Text style={styles.body}>Ce lien de suivi n'est plus actif ou n'existe pas.</Text>
          </>
        ) : share ? (
          <>
            <Text style={styles.title}>{share.stepLabel}</Text>
            {share.driverFirstName ? <Text style={styles.body}>Chauffeur : {share.driverFirstName}</Text> : null}
            {share.moto ? <Text style={styles.body}>Moto : {share.moto}</Text> : null}
            {share.plate ? <Text style={styles.body}>Plaque : {share.plate}</Text> : null}
            {eta ? <Text style={styles.eta}>{eta}</Text> : null}
            <Text style={styles.muted}>Ce lien cesse de fonctionner à la fin de la course.</Text>
          </>
        ) : (
          <ActivityIndicator size="large" color={colors.navy} />
        )}
        <BigButton label="Retour à l'accueil" onPress={home} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.md, paddingTop: spacing.lg },
  title: { fontSize: 24, fontWeight: "700", color: colors.navy },
  body: { fontSize: 16, lineHeight: 23, color: colors.text },
  eta: { fontSize: 17, fontWeight: "600", color: colors.navy },
  muted: { fontSize: 14, color: colors.muted },
});
