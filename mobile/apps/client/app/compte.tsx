import { useState } from "react";
import { Linking, View } from "react-native";
import { apiBaseUrlRaw, getFirebaseAuth } from "@izymoto/shared";
import { AccountActions } from "../src/AccountActions";
import { updateClientPhone } from "../src/clientProfile";
import { siteUrl } from "../src/links";
import { FRENCH_PHONE_ERROR, formatFrenchPhone, normalizeFrenchPhone } from "../src/phone";
import { useSession } from "../src/session";
import { Body, Button, Card, ErrorText, Field, Heading, Loading, Screen, Title } from "../src/ui";

// Compte : e-mail, téléphone modifiable, politique de confidentialité, déconnexion, suppression.
export default function Compte() {
  const { session, refresh } = useSession();
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (session.status !== "ready" || session.gate.kind !== "active") return <Loading />;
  const { user, gate } = session;
  const privacyUrl = siteUrl(apiBaseUrlRaw, "/politique-de-confidentialite");

  const savePhone = async () => {
    const uid = getFirebaseAuth().currentUser?.uid;
    const phoneNumber = normalizeFrenchPhone(phone);
    if (!uid) return;
    if (!phoneNumber) {
      setError(FRENCH_PHONE_ERROR);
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

  return (
    <Screen>
      <Title>{gate.displayName}</Title>
      <Card>
        <Heading>E-mail</Heading>
        <Body>{user.email ?? "Non renseigné"}</Body>
      </Card>
      <Card>
        <Heading>Téléphone</Heading>
        {editing ? (
          <>
            <Field
              label="Téléphone mobile (France)"
              value={phone}
              onChangeText={setPhone}
              placeholder="06 12 34 56 78"
              keyboardType="phone-pad"
              autoComplete="tel"
              textContentType="telephoneNumber"
            />
            <ErrorText>{error}</ErrorText>
            <Button label="Enregistrer" onPress={() => void savePhone()} loading={busy} />
            <Button label="Annuler" variant="link" onPress={() => { setEditing(false); setError(null); }} disabled={busy} />
          </>
        ) : (
          <>
            <Body>{formatFrenchPhone(gate.phoneNumber)}</Body>
            <Button label="Modifier le numéro" variant="secondary" onPress={() => { setPhone(gate.phoneNumber); setEditing(true); }} />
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
