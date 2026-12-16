import { getAuth, verifyPhoneNumber } from "@react-native-firebase/auth";

// Envoi du SMS par le module NATIF de Firebase Authentication (M4b2, D-034). Ce module a sa propre session native,
// mais `verifyPhoneNumber` n'ouvre AUCUNE session : il renvoie seulement un identifiant de vérification (et, sur
// Android, le code lu automatiquement). Le numéro est ensuite rattaché au compte de la session JavaScript
// (src/phoneLink.ts) : un seul compte, une seule session. Voir mobile/README.md, « Vérification du téléphone ».

export interface SmsHandle {
  /** Identifiant de vérification (à garder pour valider le code). */
  verificationId: string;
  /** Code lu automatiquement (Android, lecture automatique des SMS), le cas échéant. */
  onAutoCode: (callback: (code: string, verificationId: string) => void) => () => void;
}

/**
 * Demande l'envoi d'un SMS à `phoneNumber` (E.164). Se résout quand le SMS est parti (« sent »). `forceResend` :
 * renvoi explicite (Android). L'autorisation du serveur (clientApi.phoneAuthorize) doit avoir été obtenue avant.
 */
export function sendSms(phoneNumber: string, forceResend: boolean): Promise<SmsHandle> {
  return new Promise((resolve, reject) => {
    const listeners = new Set<(code: string, verificationId: string) => void>();
    let verificationId: string | null = null;
    let lateCode: { code: string; verificationId: string } | null = null;
    const handle = (): SmsHandle => ({
      verificationId: verificationId as string,
      onAutoCode: (callback) => {
        listeners.add(callback);
        // Code arrivé entre l'envoi et l'abonnement de l'écran.
        if (lateCode) callback(lateCode.code, lateCode.verificationId);
        return () => listeners.delete(callback);
      },
    });
    // 60 s de lecture automatique (Android) ; ignoré sur iOS.
    verifyPhoneNumber(getAuth(), phoneNumber, 60, forceResend).on(
      "state_changed",
      (snapshot) => {
        if (snapshot.state === "sent") {
          verificationId = snapshot.verificationId;
          resolve(handle());
        } else if (snapshot.state === "verified" && snapshot.code) {
          verificationId = snapshot.verificationId;
          lateCode = { code: snapshot.code, verificationId: snapshot.verificationId };
          listeners.forEach((cb) => cb(snapshot.code as string, snapshot.verificationId));
          // Vérification instantanée sans SMS : l'écran n'a pas encore été appelé, on le débloque quand même.
          resolve(handle());
        }
      },
      (error) => reject(error)
    );
  });
}
