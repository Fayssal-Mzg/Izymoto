import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { getFirebaseAuth } from "@izymoto/shared";
import { ClientApiError } from "../src/api/errors";
import { clientApi } from "../src/api/instance";
import { getInstallId } from "../src/deviceId";
import { DEFAULT_DIAL_CODE, PHONE_ERROR, formatPhone, normalizePhone } from "../src/phone";
import { PHONE_COUNTRY_ERROR, isAllowedPhone } from "../src/phoneCountries";
import { attachVerifiedPhone } from "../src/phoneLink";
import { sendSms, type SmsHandle } from "../src/phoneSms";
import {
  CODE_LENGTH,
  describeServerPhoneError,
  describeSmsAuthError,
  isCompleteCode,
  normalizeCode,
  resendWaitSeconds,
} from "../src/phoneVerification";
import { PhoneField } from "../src/PhoneField";
import { useSession } from "../src/session";
import { Body, Button, ErrorText, Field, Loading, Screen, Title } from "../src/ui";

// Vérification du téléphone par SMS (M4b2, D-034) : un écran, deux étapes (numéro, puis code à 6 chiffres).
// Demandée après l'inscription (Bootstrap) et avant la première commande (proposition) ; « Compte » la rouvre pour
// changer de numéro. Le SMS part par Firebase Authentication après autorisation du serveur (plafonds) ; le numéro est
// rattaché au compte, puis le serveur lit le numéro vérifié dans le jeton et l'écrit dans le profil : l'appli ne
// déclare jamais un numéro « vérifié ».
export default function VerifierTelephone() {
  const { session, reloadGate } = useSession();
  const router = useRouter();
  const { retour } = useLocalSearchParams<{ retour?: string }>();
  const gate = session.status === "ready" && session.gate.kind === "active" ? session.gate : null;
  const [step, setStep] = useState<"number" | "code">("number");
  const [phone, setPhone] = useState(gate?.phoneNumber ?? "");
  const [dialCode, setDialCode] = useState(DEFAULT_DIAL_CODE);
  const [e164, setE164] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const handle = useRef<SmsHandle | null>(null);
  const stopAuto = useRef<(() => void) | null>(null);
  const linked = useRef(false);
  const alive = useRef(true);
  const submitting = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopAuto.current?.();
    };
  }, []);

  // Compte à rebours du renvoi.
  useEffect(() => {
    if (step !== "code") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [step]);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [router]);

  const finish = useCallback(async () => {
    await clientApi.phoneConfirm();
    // Le serveur a retiré le numéro du compte Firebase : on relit le compte et le jeton (plus de `phone_number`).
    const current = getFirebaseAuth().currentUser;
    if (current) {
      try {
        await current.reload();
        await current.getIdToken(true);
      } catch (e) {
        console.warn("Relecture du compte impossible", (e as { code?: unknown })?.code);
      }
    }
    await reloadGate();
    if (alive.current) leave();
  }, [leave, reloadGate]);

  const describe = (e: unknown): string =>
    e instanceof ClientApiError
      ? describeServerPhoneError({ code: e.code, status: e.status, retryAfterSeconds: e.retryAfterSeconds })
      : describeSmsAuthError(e);

  const submitCode = useCallback(
    async (value: string, verificationId: string) => {
      if (submitting.current) return;
      const user = getFirebaseAuth().currentUser;
      if (!user) return;
      submitting.current = true;
      setBusy(true);
      setError(null);
      try {
        // Rattachement déjà fait (la confirmation serveur avait échoué) : on ne redemande pas le code à Firebase.
        if (!linked.current) {
          await attachVerifiedPhone(user, verificationId, value);
          linked.current = true;
        }
        await finish();
      } catch (e) {
        console.warn("Vérification du téléphone impossible", e instanceof ClientApiError ? e.code : (e as { code?: unknown })?.code);
        if (alive.current) setError(describe(e));
      } finally {
        submitting.current = false;
        if (alive.current) setBusy(false);
      }
    },
    [finish]
  );

  // `forceResend` : renvoi explicite après le délai.
  const send = async (forceResend: boolean) => {
    if (busy) return;
    const number = forceResend && e164 ? e164 : normalizePhone(phone, dialCode);
    if (!number) {
      setError(PHONE_ERROR);
      return;
    }
    if (!isAllowedPhone(number)) {
      setError(PHONE_COUNTRY_ERROR);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const user = getFirebaseAuth().currentUser;
      // Numéro déjà rattaché au compte (confirmation serveur interrompue lors d'un essai précédent) : on confirme sans SMS.
      if (!forceResend && user?.phoneNumber === number) {
        try {
          await finish();
          return;
        } catch {
          // Pas confirmable (autorisation expirée…) : on repart sur un envoi normal.
        }
      }
      const deviceId = await getInstallId();
      const auth = await clientApi.phoneAuthorize(number, deviceId);
      if (auth.alreadyVerified) {
        // Déjà vérifié côté serveur : pas de nouvel appel à /confirm, on relit le profil et on quitte l'écran.
        await reloadGate();
        Alert.alert("Numéro déjà vérifié", "Ce numéro est déjà vérifié sur votre compte.");
        if (alive.current) leave();
        return;
      }
      stopAuto.current?.();
      const sms = await sendSms(number, forceResend);
      handle.current = sms;
      linked.current = false;
      stopAuto.current = sms.onAutoCode((autoCode, verificationId) => {
        if (!alive.current) return;
        setCode(autoCode);
        void submitCode(autoCode, verificationId);
      });
      setE164(number);
      setSentAt(Date.now());
      setNow(Date.now());
      setCode("");
      setStep("code");
    } catch (e) {
      console.warn("Envoi du code impossible", e instanceof ClientApiError ? e.code : (e as { code?: unknown })?.code);
      if (alive.current) setError(describe(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  if (!gate) return <Loading />;
  const wait = resendWaitSeconds(sentAt, now);

  if (step === "code") {
    return (
      <Screen>
        <Title>Saisissez le code</Title>
        <Body>Un SMS à 6 chiffres a été envoyé au {e164 ? formatPhone(e164) : "numéro saisi"}.</Body>
        <Field
          label="Code reçu par SMS"
          value={code}
          onChangeText={(value) => setCode(normalizeCode(value))}
          keyboardType="number-pad"
          maxLength={CODE_LENGTH + 2}
          autoComplete="sms-otp"
          textContentType="oneTimeCode"
          autoFocus
        />
        <ErrorText>{error}</ErrorText>
        <View style={{ gap: 12 }}>
          <Button
            label="Valider"
            onPress={() => handle.current && void submitCode(code, handle.current.verificationId)}
            loading={busy}
            disabled={!isCompleteCode(code) || !handle.current}
          />
          <Button
            label={wait > 0 ? `Renvoyer le code (${wait} s)` : "Renvoyer le code"}
            variant="secondary"
            onPress={() => void send(true)}
            disabled={busy || wait > 0}
          />
          <Button
            label="Changer de numéro"
            variant="link"
            onPress={() => {
              stopAuto.current?.();
              setStep("number");
              setError(null);
            }}
            disabled={busy}
          />
        </View>
      </Screen>
    );
  }

  return (
    <Screen>
      <Title>Vérifiez votre numéro</Title>
      <Body>
        Nous vous envoyons un code par SMS pour confirmer votre numéro : votre chauffeur s'en servira pour vous joindre pendant la course.
      </Body>
      <PhoneField dialCode={dialCode} onDialCodeChange={setDialCode} phone={phone} onPhoneChange={setPhone} />
      <Body muted>Des frais de SMS de votre opérateur peuvent s'appliquer à l'étranger.</Body>
      <ErrorText>{error}</ErrorText>
      <View style={{ gap: 12 }}>
        <Button label="Envoyer le code" onPress={() => void send(false)} loading={busy} />
        {retour ? null : <Button label="Plus tard" variant="link" onPress={leave} disabled={busy} />}
      </View>
    </Screen>
  );
}
