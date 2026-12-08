import { useState } from "react";
import { Alert, View } from "react-native";
import {
  AuthCancelledError,
  authErrorMessage,
  deleteAccountOnServer,
  isAppleSignInAvailable,
  methodsOf,
  reauthenticate,
  getFirebaseAuth,
  type SignInMethod,
} from "@izymoto/shared";
import { useSession } from "./session";
import { Body, Button, ErrorText, Field } from "./ui";

// Déconnexion et suppression du compte (exigence Apple : suppression depuis l'appli).
export function AccountActions() {
  const { signOut, closeLocalSession } = useSession();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const doSignOut = async (force: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const result = await signOut(force);
      if (result === "push-failed") {
        Alert.alert(
          "Notifications",
          "Les notifications de cet appareil n'ont pas pu être désactivées. Vous pouvez réessayer, ou vous déconnecter quand même : dans ce cas, des notifications peuvent continuer d'arriver jusqu'à la prochaine connexion à l'appli (elles ne s'affichent plus tant que personne n'est connecté).",
          [
            { text: "Annuler", style: "cancel" },
            { text: "Réessayer", onPress: () => void doSignOut(false) },
            { text: "Se déconnecter quand même", style: "destructive", onPress: () => void doSignOut(true) },
          ]
        );
      }
    } catch (e) {
      setError(authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doDelete = async () => {
    const user = getFirebaseAuth().currentUser;
    if (!user) return;
    setBusy(true);
    setError(null);
    try {
      const methods = methodsOf(user);
      // Méthode de reconnexion : mot de passe, sinon Apple (iPhone), sinon Google.
      const appleOk = methods.includes("apple") && (await isAppleSignInAvailable());
      const method: SignInMethod | undefined = methods.includes("password")
        ? "password"
        : appleOk
          ? "apple"
          : methods.includes("google")
            ? "google"
            : undefined;
      if (!method) {
        setError("Reconnectez-vous avec votre méthode habituelle pour supprimer ce compte, ou faites-le depuis izymoto.com/profil.");
        return;
      }
      if (method === "password" && password.length === 0) {
        setError("Saisissez votre mot de passe pour confirmer.");
        return;
      }
      await reauthenticate(user, method, password);
      // Révocation du jeton Apple : `revokeAccessToken` (Firebase JS) attend un jeton d'accès
      // Apple, que la connexion native ne fournit pas (seulement identityToken et
      // authorizationCode). Résultat honnête : "failed", journalisé par le serveur.
      await deleteAccountOnServer(user, methods.includes("apple") ? "failed" : undefined);
      await closeLocalSession();
      Alert.alert("Compte supprimé", "Votre compte a été supprimé.");
    } catch (e) {
      if (!(e instanceof AuthCancelledError)) setError(authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const askConfirmation = () =>
    Alert.alert(
      "Supprimer mon compte",
      "Cette action est définitive. Votre profil et vos données seront supprimés ; seules les informations que la loi nous impose de conserver (comptabilité) sont gardées.",
      [
        { text: "Annuler", style: "cancel" },
        { text: "Continuer", style: "destructive", onPress: () => setConfirming(true) },
      ]
    );

  const user = getFirebaseAuth().currentUser;
  const needsPassword = user ? methodsOf(user).includes("password") : false;

  return (
    <View style={{ gap: 12 }}>
      <ErrorText>{error}</ErrorText>
      <Button label="Se déconnecter" variant="secondary" onPress={() => void doSignOut(false)} disabled={busy} />
      {confirming ? (
        <View style={{ gap: 12 }}>
          <Body>
            {needsPassword
              ? "Pour confirmer la suppression, saisissez votre mot de passe."
              : "Pour confirmer la suppression, vous allez vous reconnecter."}
          </Body>
          {needsPassword ? (
            <Field label="Mot de passe" secureTextEntry value={password} onChangeText={setPassword} autoCapitalize="none" />
          ) : null}
          <Button label="Supprimer définitivement mon compte" variant="danger" onPress={() => void doDelete()} loading={busy} />
          <Button label="Annuler" variant="link" onPress={() => setConfirming(false)} disabled={busy} />
        </View>
      ) : (
        <Button label="Supprimer mon compte" variant="danger" onPress={askConfirmation} disabled={busy} />
      )}
    </View>
  );
}
