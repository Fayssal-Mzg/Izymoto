import { useState } from "react";
import { View } from "react-native";
import { getFirebaseAuth } from "@izymoto/shared";
import { NotClientError, saveClientProfile } from "../src/clientProfile";
import { FRENCH_PHONE_ERROR, normalizeFrenchPhone } from "../src/phone";
import { joinName, splitName } from "../src/profile";
import { useSession } from "../src/session";
import { Body, Button, ErrorText, Field, Screen, Title } from "../src/ui";
import { AccountActions } from "../src/AccountActions";

// Profil (premier passage) : prénom, nom, téléphone. Préremplissage depuis Apple / Google (nom du compte) ou
// depuis un profil créé sur le site. Le téléphone est saisi, pas encore vérifié par SMS (lot M4b2).
export default function CompleterProfil() {
  const { session, refresh } = useSession();
  const known = session.status === "ready" && session.gate.kind === "needs-profile" ? session.gate : null;
  const user = session.status === "ready" ? session.user : null;
  const initial = splitName(known?.displayName || user?.displayName);
  const [firstName, setFirstName] = useState(initial.firstName);
  const [lastName, setLastName] = useState(initial.lastName);
  const [phone, setPhone] = useState(known?.phoneNumber ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const current = getFirebaseAuth().currentUser;
    if (!current) return;
    const displayName = joinName(firstName, lastName);
    if (!displayName) {
      setError("Saisissez votre prénom et votre nom (lettres, espaces, tirets et apostrophes).");
      return;
    }
    const phoneNumber = normalizeFrenchPhone(phone);
    if (!phoneNumber) {
      setError(FRENCH_PHONE_ERROR);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveClientProfile(current, { displayName, phoneNumber });
      // La session relit le profil : l'accueil s'ouvre.
      await refresh();
    } catch (e) {
      console.warn("Enregistrement du profil impossible", e);
      // Compte chauffeur ou admin découvert à l'écriture : la session relit le profil et ferme l'accès.
      if (e instanceof NotClientError) {
        await refresh();
        return;
      }
      setError("Votre profil n'a pas pu être enregistré. Vérifiez votre connexion et réessayez.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Title>Quelques informations</Title>
      <Body>Votre chauffeur utilisera votre numéro pour vous joindre pendant la course.</Body>
      <Field label="Prénom" value={firstName} onChangeText={setFirstName} autoComplete="given-name" textContentType="givenName" />
      <Field label="Nom" value={lastName} onChangeText={setLastName} autoComplete="family-name" textContentType="familyName" />
      <Field
        label="Téléphone mobile (France)"
        value={phone}
        onChangeText={setPhone}
        placeholder="06 12 34 56 78"
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
      />
      <Body muted>Le numéro est enregistré au format +33.</Body>
      <ErrorText>{error}</ErrorText>
      <View style={{ gap: 12 }}>
        <Button label="Continuer" onPress={() => void submit()} loading={busy} />
      </View>
      <AccountActions />
    </Screen>
  );
}
