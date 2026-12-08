// Configuration publique de l'appli, lue dans les variables EXPO_PUBLIC_* (aucun secret ici).
// Les références doivent rester littérales : Expo ne remplace que `process.env.EXPO_PUBLIC_X`.

export const firebaseConfig = {
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
};

export const apiBaseUrlRaw = process.env.EXPO_PUBLIC_API_BASE_URL;

export const googleClientIds = {
  web: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
  ios: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
};

// Variables absentes (liste des noms, pour un message d'erreur de configuration).
export function missingConfig(): string[] {
  const missing: string[] = [];
  if (!firebaseConfig.apiKey) missing.push("EXPO_PUBLIC_FIREBASE_API_KEY");
  if (!firebaseConfig.authDomain) missing.push("EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN");
  if (!firebaseConfig.projectId) missing.push("EXPO_PUBLIC_FIREBASE_PROJECT_ID");
  if (!firebaseConfig.appId) missing.push("EXPO_PUBLIC_FIREBASE_APP_ID");
  if (!apiBaseUrlRaw) missing.push("EXPO_PUBLIC_API_BASE_URL");
  return missing;
}
