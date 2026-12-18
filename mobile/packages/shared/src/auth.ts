import * as AppleAuthentication from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  type AuthCredential,
  type User,
} from "firebase/auth";
import { GoogleSignin, isSuccessResponse } from "@react-native-google-signin/google-signin";
import { Platform } from "react-native";
import { AuthCancelledError } from "./authErrors";
import { revokeAppleCode, type AppleRevocationResult } from "./appleRevocation";
import { firebaseConfig, googleClientIds } from "./config";
import { getFirebaseAuth } from "./firebase";
import { createAppleNonce } from "./nonce";

// ---------- E-mail / mot de passe ----------

export async function signInWithEmail(email: string, password: string): Promise<void> {
  await signInWithEmailAndPassword(getFirebaseAuth(), email.trim(), password);
}

export async function sendResetEmail(email: string): Promise<void> {
  await sendPasswordResetEmail(getFirebaseAuth(), email.trim());
}

// ---------- Google ----------

let googleConfigured = false;

async function googleCredential(): Promise<AuthCredential> {
  if (!googleConfigured) {
    GoogleSignin.configure({ webClientId: googleClientIds.web, iosClientId: googleClientIds.ios });
    googleConfigured = true;
  }
  if (Platform.OS === "android") await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  const response = await GoogleSignin.signIn();
  if (!isSuccessResponse(response)) throw new AuthCancelledError();
  const idToken = response.data.idToken;
  if (!idToken) throw new Error("Jeton Google indisponible");
  return GoogleAuthProvider.credential(idToken);
}

export async function signInWithGoogle(): Promise<void> {
  await signInWithCredential(getFirebaseAuth(), await googleCredential());
}

// ---------- Apple (iPhone uniquement) ----------

export async function isAppleSignInAvailable(): Promise<boolean> {
  if (Platform.OS !== "ios") return false;
  try {
    return await AppleAuthentication.isAvailableAsync();
  } catch {
    return false;
  }
}

// Nonce : valeur brute aléatoire pour Firebase, empreinte SHA-256 pour Apple.
async function appleCredential(): Promise<{
  credential: AuthCredential;
  fullName: string | null;
  authorizationCode: string | null;
}> {
  const nonce = await createAppleNonce({
    getRandomBytes: (n) => Crypto.getRandomBytes(n),
    sha256Hex: (value) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value),
  });
  let apple: AppleAuthentication.AppleAuthenticationCredential;
  try {
    apple = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: nonce.hashed,
    });
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_REQUEST_CANCELED") throw new AuthCancelledError();
    throw error;
  }
  if (!apple.identityToken) throw new Error("Jeton Apple indisponible");
  const credential = new OAuthProvider("apple.com").credential({ idToken: apple.identityToken, rawNonce: nonce.raw });
  const parts = [apple.fullName?.givenName, apple.fullName?.familyName].filter(
    (p): p is string => typeof p === "string" && p.trim().length > 0
  );
  return {
    credential,
    fullName: parts.length > 0 ? parts.join(" ").trim() : null,
    authorizationCode: apple.authorizationCode ?? null,
  };
}

export async function signInWithApple(): Promise<void> {
  const { credential, fullName } = await appleCredential();
  const result = await signInWithCredential(getFirebaseAuth(), credential);
  // Apple ne transmet le nom qu'à la première connexion : on l'enregistre sur le compte
  // Firebase (updateProfile), sans écrire dans Firestore.
  if (fullName && !result.user.displayName) {
    try {
      await updateProfile(result.user, { displayName: fullName });
    } catch (error) {
      console.warn("Nom Apple non enregistré", error);
    }
  }
}

// ---------- Reconnexion (suppression du compte) ----------

export type SignInMethod = "password" | "google" | "apple";

// Méthodes liées au compte, d'après Firebase.
export function methodsOf(user: User): SignInMethod[] {
  const methods: SignInMethod[] = [];
  for (const p of user.providerData) {
    if (p.providerId === "password") methods.push("password");
    else if (p.providerId === "google.com") methods.push("google");
    else if (p.providerId === "apple.com") methods.push("apple");
  }
  return methods;
}

// Reconnexion selon la méthode. Pour Apple, renvoie le code d'autorisation de cette
// reconnexion (à utiliser une seule fois pour la révocation) ; null sinon.
export async function reauthenticate(user: User, method: SignInMethod, password?: string): Promise<string | null> {
  if (method === "password") {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email ?? "", password ?? ""));
  } else if (method === "google") {
    await reauthenticateWithCredential(user, await googleCredential());
  } else {
    const { credential, authorizationCode } = await appleCredential();
    await reauthenticateWithCredential(user, credential);
    return authorizationCode;
  }
  return null;
}

// Révoque le jeton Apple du compte avec le code de la reconnexion Apple (jeton Firebase frais).
// Ne lève jamais d'exception : "ok" ou "failed" (la suppression continue dans tous les cas).
export async function revokeAppleAuthorizationCode(
  code: string | null | undefined,
  iosBundleId?: string
): Promise<AppleRevocationResult> {
  if (!code) return "failed";
  try {
    const user = getFirebaseAuth().currentUser;
    const idToken = user ? await user.getIdToken(true) : null;
    return await revokeAppleCode(code, idToken, { apiKey: firebaseConfig.apiKey, iosBundleId });
  } catch {
    return "failed";
  }
}

// Ferme la session Firebase et efface la session locale Google (le sélecteur de compte
// réapparaît à la prochaine connexion).
export async function signOutEverywhere(): Promise<void> {
  try {
    await GoogleSignin.signOut();
  } catch {
    // Sans importance : la session Firebase est fermée de toute façon.
  }
  await firebaseSignOut(getFirebaseAuth());
}
