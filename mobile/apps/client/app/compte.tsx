import { useState } from "react";
import { Linking, View } from "react-native";
import { useRouter } from "expo-router";
import { apiBaseUrlRaw, getFirebaseAuth } from "@izymoto/shared";
import { AccountActions } from "../src/AccountActions";
import { needsEmailVerification, refreshEmailVerified, sendVerificationLink } from "../src/emailVerification";
import { siteUrl } from "../src/links";
import { formatPhone } from "../src/phone";
import { useSession } from "../src/session";
import { Body, Button, Card, Heading, Loading, Screen, Title } from "../src/ui";

// Compte : e-mail, téléphone (vérifié par SMS, modifiable par une nouvelle vérification), politique de confidentialité, déconnexion, suppression.
export default function Compte() {
  const { session, refresh } = useSession();
  const router = useRouter();
  const [verifyInfo, setVerifyInfo] = useState<string | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  if (session.status !== "ready" || session.gate.kind !== "active") return <Loading />;
  const { user, gate } = session;
  const privacyUrl = siteUrl(apiBaseUrlRaw, "/politique-de-confidentialite");

  const resendVerification = async () => {
    const current = getFirebaseAuth().currentUser;
    if (!current) return;
    setVerifyBusy(true);
    try {
      const result = await sendVerificationLink(current);
      setVerifyInfo(
        result.sent
          ? "Lien envoyé : consultez votre boîte e-mail."
          : `Un lien vient d'être envoyé. Patientez ${result.waitSeconds} s avant de le renvoyer.`
      );
    } catch (e) {
      console.warn("Envoi du lien de vérification impossible", e);
      setVerifyInfo("Le lien n'a pas pu être envoyé. Réessayez dans un instant.");
    } finally {
      setVerifyBusy(false);
    }
  };

  const checkVerification = async () => {
    const current = getFirebaseAuth().currentUser;
    if (!current) return;
    setVerifyBusy(true);
    try {
      const verified = await refreshEmailVerified(current);
      setVerifyInfo(verified ? null : "Adresse toujours non vérifiée : ouvrez le lien reçu par e-mail, puis réessayez.");
      if (verified) await refresh();
    } catch (e) {
      console.warn("Relecture de la vérification impossible", e);
      setVerifyInfo("Vérification impossible pour le moment. Réessayez dans un instant.");
    } finally {
      setVerifyBusy(false);
    }
  };

  return (
    <Screen>
      <Title>{gate.displayName}</Title>
      <Card>
        <Heading>E-mail</Heading>
        <Body>{user.email ?? "Non renseigné"}</Body>
        {needsEmailVerification(user) ? (
          <>
            <Body muted>Adresse non vérifiée. Vous pouvez continuer à commander ; la vérification est demandée pour recevoir des factures entreprise.</Body>
            {verifyInfo ? <Body muted>{verifyInfo}</Body> : null}
            <Button label="Renvoyer le lien" variant="secondary" onPress={() => void resendVerification()} loading={verifyBusy} />
            <Button label="J'ai vérifié mon adresse" variant="link" onPress={() => void checkVerification()} disabled={verifyBusy} />
          </>
        ) : null}
      </Card>
      <Card>
        <Heading>Téléphone</Heading>
        <Body>{formatPhone(gate.phoneNumber)}</Body>
        <Body muted>{gate.phoneVerified ? "Numéro vérifié par SMS." : "Numéro non vérifié : la vérification par SMS est demandée avant votre première course."}</Body>
        <Button
          label={gate.phoneVerified ? "Changer de numéro" : "Vérifier mon numéro"}
          variant="secondary"
          onPress={() => router.push("/verifier-telephone?retour=1")}
        />
      </Card>
      <View style={{ gap: 12 }}>
        <Button
          label="Politique de confidentialité"
          variant="link"
          disabled={!privacyUrl}
          onPress={() => privacyUrl && void Linking.openURL(privacyUrl)}
        />
        <AccountActions />
      </View>
    </Screen>
  );
}
