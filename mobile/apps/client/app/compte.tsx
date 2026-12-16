import { useState } from "react";
import { Linking, View } from "react-native";
import { apiBaseUrlRaw, getFirebaseAuth } from "@izymoto/shared";
import { AccountActions } from "../src/AccountActions";
import { updateClientPhone } from "../src/clientProfile";
import { needsEmailVerification, refreshEmailVerified, sendVerificationLink } from "../src/emailVerification";
import { siteUrl } from "../src/links";
import { DEFAULT_DIAL_CODE, PHONE_ERROR, formatPhone, normalizePhone } from "../src/phone";
import { PhoneField } from "../src/PhoneField";
import { useSession } from "../src/session";
import { Body, Button, Card, ErrorText, Heading, Loading, Screen, Title } from "../src/ui";

// Compte : e-mail, téléphone modifiable, politique de confidentialité, déconnexion, suppression.
export default function Compte() {
  const { session, refresh } = useSession();
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState("");
  const [dialCode, setDialCode] = useState(DEFAULT_DIAL_CODE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifyInfo, setVerifyInfo] = useState<string | null>(null);
  const [verifyBusy, setVerifyBusy] = useState(false);
  if (session.status !== "ready" || session.gate.kind !== "active") return <Loading />;
  const { user, gate } = session;
  const privacyUrl = siteUrl(apiBaseUrlRaw, "/politique-de-confidentialite");

  const savePhone = async () => {
    const uid = getFirebaseAuth().currentUser?.uid;
    const phoneNumber = normalizePhone(phone, dialCode);
    if (!uid) return;
    if (!phoneNumber) {
      setError(PHONE_ERROR);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await updateClientPhone(uid, phoneNumber);
      await refresh();
      setEditing(false);
    } catch (e) {
      console.warn("Mise à jour du téléphone impossible", e);
      setError("Le numéro n'a pas pu être enregistré. Réessayez dans un instant.");
    } finally {
      setBusy(false);
    }
  };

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
        {editing ? (
          <>
            <PhoneField dialCode={dialCode} onDialCodeChange={setDialCode} phone={phone} onPhoneChange={setPhone} />
            <ErrorText>{error}</ErrorText>
            <Button label="Enregistrer" onPress={() => void savePhone()} loading={busy} />
            <Button label="Annuler" variant="link" onPress={() => { setEditing(false); setError(null); }} disabled={busy} />
          </>
        ) : (
          <>
            <Body>{formatPhone(gate.phoneNumber)}</Body>
            <Button label="Modifier le numéro" variant="secondary" onPress={() => { setPhone(""); setDialCode(DEFAULT_DIAL_CODE); setEditing(true); }} />
          </>
        )}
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
