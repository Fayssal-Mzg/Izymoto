import { useEffect, useState } from "react";
import { Linking, StyleSheet, View } from "react-native";
import * as AppleAuthentication from "expo-apple-authentication";
import {
  AuthCancelledError,
  authErrorMessage,
  isAppleSignInAvailable,
  sendResetEmail,
  signInWithApple,
  signInWithEmail,
  signInWithGoogle,
} from "@izymoto/shared";
import { Body, Button, ErrorText, Field, Screen, Title } from "../src/ui";

const SIGNUP_URL = "https://izymoto.com/chauffeur/inscription";

export default function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"login" | "reset">("login");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [appleAvailable, setAppleAvailable] = useState(false);

  useEffect(() => {
    void isAppleSignInAvailable().then(setAppleAvailable);
  }, []);

  // La navigation est automatique : la session connectée fait disparaître cet écran.
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await action();
    } catch (e) {
      if (!(e instanceof AuthCancelledError)) setError(authErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const submitEmail = () => {
    if (!email.trim() || !password) {
      setError("Saisissez votre e-mail et votre mot de passe.");
      return;
    }
    void run(() => signInWithEmail(email, password));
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

  return (
    <Screen>
      <View style={{ height: 24 }} />
      <Title>Espace chauffeur</Title>
      <Body muted>Connectez-vous avec le compte utilisé pour votre inscription sur izymoto.com.</Body>

      {mode === "login" ? (
        <>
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
          <Field
            label="E-mail"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
          />
          <Field
            label="Mot de passe"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="current-password"
            textContentType="password"
          />
          <ErrorText>{error}</ErrorText>
          <Button label="Se connecter" onPress={submitEmail} loading={busy} />
          <Button label="Mot de passe oublié ?" variant="link" onPress={() => { setMode("reset"); setError(null); }} disabled={busy} />
          <Button label="Pas encore chauffeur ? S'inscrire sur izymoto.com" variant="link" onPress={() => void Linking.openURL(SIGNUP_URL)} />
        </>
      ) : (
        <>
          <Body>Saisissez votre adresse e-mail : nous vous enverrons un lien pour choisir un nouveau mot de passe.</Body>
          <Field
            label="E-mail"
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
          />
          <ErrorText>{error}</ErrorText>
          {info ? <Body>{info}</Body> : null}
          <Button label="Envoyer le lien" onPress={submitReset} loading={busy} />
          <Button label="Retour à la connexion" variant="link" onPress={() => { setMode("login"); setError(null); setInfo(null); }} disabled={busy} />
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  appleButton: { height: 48, width: "100%" },
});
