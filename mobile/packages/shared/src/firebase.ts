import AsyncStorage from "@react-native-async-storage/async-storage";
import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, getReactNativePersistence, initializeAuth, type Auth, type Persistence } from "firebase/auth";
import { getFirestore, initializeFirestore, type Firestore } from "firebase/firestore";
import { firebaseConfig, missingConfig } from "./config";

// Les types publics de « firebase/auth » ne déclarent pas la variante React Native (connu) :
// Metro charge bien la version « react-native » du paquet, qui l'exporte.
declare module "firebase/auth" {
  export function getReactNativePersistence(storage: {
    setItem(key: string, value: string): Promise<void>;
    getItem(key: string): Promise<string | null>;
    removeItem(key: string): Promise<void>;
  }): Persistence;
}

// Initialisation unique de Firebase (SDK JavaScript, D-018). La session survit à la
// fermeture de l'appli grâce à la persistance AsyncStorage.

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (appInstance) return appInstance;
  const missing = missingConfig();
  if (missing.length > 0) throw new Error(`Configuration manquante : ${missing.join(", ")}`);
  appInstance = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  return appInstance;
}

export function getFirebaseAuth(): Auth {
  if (authInstance) return authInstance;
  const app = getFirebaseApp();
  try {
    authInstance = initializeAuth(app, { persistence: getReactNativePersistence(AsyncStorage) });
  } catch {
    // Déjà initialisé (rechargement à chaud) : on reprend l'instance existante.
    authInstance = getAuth(app);
  }
  return authInstance;
}

export function getFirebaseDb(): Firestore {
  if (dbInstance) return dbInstance;
  const app = getFirebaseApp();
  try {
    dbInstance = initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  } catch {
    dbInstance = getFirestore(app);
  }
  return dbInstance;
}
