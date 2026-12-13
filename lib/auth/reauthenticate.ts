import {
  EmailAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  type User,
} from "firebase/auth";

// Reconnexion avant une action sensible (modification de l'IBAN) : mot de passe, Apple ou Google.
// Même logique que la suppression de compte (app/profil/page.tsx).
export const usesPasswordProvider = (user: User) => user.providerData.some((p) => p.providerId === "password");

export async function reauthenticate(user: User, password?: string): Promise<void> {
  if (usesPasswordProvider(user)) {
    if (!password) throw new Error("Saisissez votre mot de passe pour confirmer.");
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email ?? "", password));
  } else if (user.providerData.some((p) => p.providerId === "apple.com")) {
    await reauthenticateWithPopup(user, new OAuthProvider("apple.com"));
  } else {
    await reauthenticateWithPopup(user, new GoogleAuthProvider());
  }
  // Jeton neuf : il porte la nouvelle heure de connexion.
  await user.getIdToken(true);
}
