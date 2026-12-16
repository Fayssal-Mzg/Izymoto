import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import * as AppleAuthentication from "expo-apple-authentication";
import { createUserWithEmailAndPassword } from "firebase/auth";
import {
  AuthCancelledError,
  authErrorMessage,
  getFirebaseAuth,
  isAppleSignInAvailable,
  sendResetEmail,
  signInWithApple,
  signInWithEmail,
  signInWithGoogle,
} from "@izymoto/shared";
import { sendInitialVerificationLink } from "../src/emailVerification";
import { Body, Button, ErrorText, Field, Screen, Title } from "../src/ui";

type Mode = "login" | "signup" | "reset";

const MIN_PASSWORD = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function signupErrorMessage(error: unknown): string {
  const code = typeof error === "object" && error !== null ? String((error as { code?: unknown }).code ?? "") : "";
  if (code === "auth/email-already-in-use") return "Un compte existe déjà avec cette adresse : connectez-vous, ou demandez un nouveau mot de passe.";
  if (code === "auth/weak-password") return `Mot de passe trop faible : ${MIN_PASSWORD} caractères au moins.`;
  if (code === "auth/invalid-email") return "Cette adresse e-mail n'est pas valide.";
  return authErrorMessage(error);
}

// Connexion et création de compte : Apple (iPhone seulement), Google, e-mail + mot de passe. Aucun profil n'est
// écrit ici : après la connexion, l'écran « Votre profil » demande le nom et le téléphone.
export default function Login() {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [appleAvailable, setAppleAvailable] = useState(false);

  useEffect(() => {
    void isAppleSignInAvailable().then(setAppleAvailable);
  }, []);

  // La navigation est automatique : la session connectée fait disparaître cet écran.
  const run = async (action: () => Promise<void>, messageOf: (e: unknown) => string = authErrorMessage) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await action();
    } catch (e) {
      if (!(e instanceof AuthCancelledError)) setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
    setInfo(null);
    setPassword("");
    setConfirm("");
  };

  const submitLogin = () => {
    if (!email.trim() || !password) {
      setError("Saisissez votre e-mail et votre mot de passe.");
      return;
    }
    void run(() => signInWithEmail(email, password));
  };

  const submitSignup = () => {
    if (!EMAIL_RE.test(email.trim())) {
      setError("Saisissez une adresse e-mail valide.");
      return;
    }
    if (password.length < MIN_PASSWORD) {
      setError(`Choisissez un mot de passe d'au moins ${MIN_PASSWORD} caractères.`);
      return;
    }
    if (password !== confirm) {
      setError("Les deux mots de passe ne sont pas identiques.");
      return;
    }
    void run(async () => {
      const credential = await createUserWithEmailAndPassword(getFirebaseAuth(), email.trim(), password);
      // Non bloquant (D-030) : le lien est envoyé, le client peut commander tout de suite.
      await sendInitialVerificationLink(credential.user);
    }, signupErrorMessage);
  };

  const submitReset = () => {
    if (!email.trim()) {
      setError("Saisissez votre adresse e-mail.");
      return;
    }
    void run(async () => {
      try {
        await sendResetEmail(email);
      } catch (e) {
        // Réponse volontairement identique si le compte n'existe pas (pas d'énumération).
        const code = (e as { code?: string }).code;
        if (code !== "auth/user-not-found") throw e;
      }
      setInfo("Si un compte existe pour cette adresse, un e-mail de réinitialisation vient d'être envoyé.");
    });
  };

  const emailField = (
    <Field
      label="E-mail"
      value={email}
      onChangeText={setEmail}
      autoCapitalize="none"
      autoComplete="email"
      keyboardType="email-address"
      textContentType="emailAddress"
    />
  );

  return (
    <Screen>
      <View style={{ height: 24 }} />
      <Title>{mode === "signup" ? "Créer votre compte" : mode === "reset" ? "Mot de passe oublié" : "Bienvenue sur Izymoto"}</Title>

      {mode === "reset" ? (
        <>
          <Body>Saisissez votre adresse e-mail : nous vous enverrons un lien pour choisir un nouveau mot de passe.</Body>
          {emailField}
          <ErrorText>{error}</ErrorText>
          {info ? <Body>{info}</Body> : null}
          <Button label="Envoyer le lien" onPress={submitReset} loading={busy} />
          <Button label="Retour à la connexion" variant="link" onPress={() => switchMode("login")} disabled={busy} />
        </>
      ) : (
        <>
          <Body muted>
            {mode === "signup" ? "Créez votre compte en une minute, puis réservez votre moto-taxi." : "Connectez-vous pour réserver votre moto-taxi."}
          </Body>
          {appleAvailable ? (
            <AppleAuthentication.AppleAuthenticationButton
              buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
              buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
              cornerRadius={10}
              style={styles.appleButton}
              onPress={() => void run(signInWithApple)}
            />
          ) : null}
          <Button label="Continuer avec Google" variant="secondary" onPress={() => void run(signInWithGoogle)} disabled={busy} />
          <Body muted>ou avec votre e-mail</Body>
          {emailField}
          <Field
            label="Mot de passe"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            textContentType={mode === "signup" ? "newPassword" : "password"}
          />
          {mode === "signup" ? (
            <Field
              label="Confirmer le mot de passe"
              value={confirm}
              onChangeText={setConfirm}
              secureTextEntry
              autoCapitalize="none"
              autoComplete="new-password"
              textContentType="newPassword"
            />
          ) : null}
          <ErrorText>{error}</ErrorText>
          {mode === "signup" ? (
            <>
              <Button label="Créer mon compte" onPress={submitSignup} loading={busy} />
              <Button label="J'ai déjà un compte" variant="link" onPress={() => switchMode("login")} disabled={busy} />
            </>
          ) : (
            <>
              <Button label="Se connecter" onPress={submitLogin} loading={busy} />
              <Button label="Mot de passe oublié ?" variant="link" onPress={() => switchMode("reset")} disabled={busy} />
              <Button label="Pas encore de compte ? Créer un compte" variant="link" onPress={() => switchMode("signup")} disabled={busy} />
            </>
          )}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  appleButton: { height: 48, width: "100%" },
});
