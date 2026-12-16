import { PhoneAuthProvider, linkWithCredential, updatePhoneNumber, type User } from "firebase/auth";

/**
 * Rattache le numéro vérifié (identifiant de vérification du module natif + code) au compte de la session JavaScript.
 * Même service Identity Toolkit des deux côtés : l'identifiant de vérification est un « sessionInfo » valable pour
 * n'importe quel client du projet. Premier numéro : `linkWithCredential` ; changement de numéro (un numéro est déjà
 * rattaché) : `updatePhoneNumber`, qui remplace l'ancien sans jamais laisser le compte sans numéro si le code est faux.
 * Un numéro déjà porté par un autre compte lève `auth/credential-already-in-use`. Le jeton est ensuite rafraîchi : le
 * serveur lit `phone_number` dans le jeton (POST /api/client/phone/confirm).
 */
export async function attachVerifiedPhone(user: User, verificationId: string, code: string): Promise<void> {
  const credential = PhoneAuthProvider.credential(verificationId, code);
  if (user.providerData.some((p) => p.providerId === PhoneAuthProvider.PROVIDER_ID)) {
    await updatePhoneNumber(user, credential);
  } else {
    await linkWithCredential(user, credential);
  }
  await user.getIdToken(true);
}
