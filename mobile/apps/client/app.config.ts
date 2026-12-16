import type { ConfigContext, ExpoConfig } from "expo/config";
import { assertVariantConfig, resolveAppVariant, stripeKeyProblems } from "./config-guard";

// Configuration de l'appli Client (M4b1, D-018, D-029). Aucune valeur propre à un compte n'est écrite
// ici : identifiant de projet EAS, identifiants Google, etc. viennent de variables d'environnement
// (voir mobile/README.md, « Appli Client »). Aucun secret.

const SUFFIX = ".apps.googleusercontent.com";
const iosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? "";
// Schéma d'URL de retour Google (iOS) : identifiant client iOS « inversé ».
const googleIosUrlScheme = iosClientId.endsWith(SUFFIX)
  ? `com.googleusercontent.apps.${iosClientId.slice(0, -SUFFIX.length)}`
  : undefined;

const projectId = process.env.EAS_PROJECT_ID || undefined;

// Liens universels (M4e, D-033) : hôte du serveur de la variante (https://izymoto.com en production, serveur de
// staging sinon : l'appli de test ne revendique donc jamais les liens de production). Seul le chemin /t/ est lié
// (suivi d'un trajet partagé). Base absente ou non https : aucun lien universel.
function linkHost(base: string | undefined): string | undefined {
  const match = /^https:\/\/([A-Za-z0-9.-]+)\/?$/.exec((base ?? "").trim());
  return match?.[1]?.toLowerCase();
}

// Clé Google Maps (Android), lue au build (variable EAS, restreinte au package et à l'API Maps SDK). Absente :
// l'appli compile quand même et remplace la carte par un fond neutre (src/home/mapSupport.ts).

// Une compilation `production` ne doit jamais partir avec une configuration incomplète.
const REQUIRED_FOR_PRODUCTION = [
  "EAS_PROJECT_ID",
  "EXPO_PUBLIC_API_BASE_URL",
  "EXPO_PUBLIC_FIREBASE_API_KEY",
  "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "EXPO_PUBLIC_FIREBASE_PROJECT_ID",
  "EXPO_PUBLIC_FIREBASE_APP_ID",
  "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID",
  "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID",
  "EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY",
];

export default ({ config }: ConfigContext): ExpoConfig => {
  // Variante (APP_VARIANT, eas.json) : staging = identité distincte (package, schéma), prod = identité de
  // production. Le garde-fou refuse tout mélange variante / profil / environnement.
  const variant = resolveAppVariant({ variant: process.env.APP_VARIANT, profile: process.env.EAS_BUILD_PROFILE });
  assertVariantConfig({
    variant,
    profile: process.env.EAS_BUILD_PROFILE,
    firebaseProjectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
    apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL,
    authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
    storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
  });
  // Clé publiable Stripe : pk_live_ refusée hors variante prod (le même contrôle est refait au lancement de l'appli).
  const stripeProblems = stripeKeyProblems({ variant, publishableKey: process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY });
  if (stripeProblems.length > 0) throw new Error(`Configuration refusée : ${stripeProblems.join(" ; ")}.`);
  const staging = variant === "staging";
  const host = linkHost(process.env.EXPO_PUBLIC_API_BASE_URL);
  const googleMapsAndroidKey = process.env.GOOGLE_MAPS_ANDROID_API_KEY?.trim() || undefined;

  if (process.env.EAS_BUILD_PROFILE === "production") {
    const missing = REQUIRED_FOR_PRODUCTION.filter((name) => !process.env[name]);
    if (missing.length > 0) throw new Error(`Variables manquantes pour la production : ${missing.join(", ")}`);
    if (process.env.EXPO_PUBLIC_API_BASE_URL !== "https://izymoto.com") {
      throw new Error("EXPO_PUBLIC_API_BASE_URL doit valoir exactement https://izymoto.com pour la production.");
    }
  }

  return {
    ...config,
    name: staging ? "Izymoto (staging)" : "Izymoto",
    slug: "izymoto-client",
    owner: "izymoto",
    version: "1.0.0",
    scheme: staging ? "izymoto-client-staging" : "izymoto-client",
    orientation: "portrait",
    userInterfaceStyle: "light",
    runtimeVersion: { policy: "appVersion" },
    ...(projectId ? { updates: { url: `https://u.expo.dev/${projectId}`, fallbackToCacheTimeout: 0 } } : {}),
    ios: {
      bundleIdentifier: staging ? "com.izymoto.client.staging" : "com.izymoto.client",
      supportsTablet: false,
      usesAppleSignIn: true,
      // Liens universels /t/{jeton} (M4e) : le fichier apple-app-site-association du serveur doit lister cette appli.
      ...(host ? { associatedDomains: [`applinks:${host}`] } : {}),
      infoPlist: {
        // Chiffrement standard uniquement (HTTPS) : pas de déclaration d'export à fournir.
        ITSAppUsesNonExemptEncryption: false,
      },
      // iOS : GoogleService-Info.plist (variable EAS de type fichier), requis par @react-native-firebase/app.
      ...(process.env.GOOGLE_SERVICE_INFO_PLIST ? { googleServicesFile: process.env.GOOGLE_SERVICE_INFO_PLIST } : {}),
      privacyManifests: {
        NSPrivacyTracking: false,
        NSPrivacyCollectedDataTypes: [
          {
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeEmailAddress",
            NSPrivacyCollectedDataTypeLinked: true,
            NSPrivacyCollectedDataTypeTracking: false,
            NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
          },
          {
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeName",
            NSPrivacyCollectedDataTypeLinked: true,
            NSPrivacyCollectedDataTypeTracking: false,
            NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
          },
          {
            // Numéro de téléphone du client (joignable par le chauffeur pendant une course).
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypePhoneNumber",
            NSPrivacyCollectedDataTypeLinked: true,
            NSPrivacyCollectedDataTypeTracking: false,
            NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
          },
          {
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeUserID",
            NSPrivacyCollectedDataTypeLinked: true,
            NSPrivacyCollectedDataTypeTracking: false,
            NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
          },
          {
            // Position du client (au premier plan seulement) : envoyée au serveur pour l'aide à la saisie
            // (proximité, adresse de départ du devis). Liée au compte, jamais utilisée pour le pistage.
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypePreciseLocation",
            NSPrivacyCollectedDataTypeLinked: true,
            NSPrivacyCollectedDataTypeTracking: false,
            NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
          },
          {
            // Jeton d'appareil des notifications.
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeDeviceID",
            NSPrivacyCollectedDataTypeLinked: true,
            NSPrivacyCollectedDataTypeTracking: false,
            NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
          },
        ],
        // API « à justification » utilisées par React Native, Expo et le stockage local.
        NSPrivacyAccessedAPITypes: [
          { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults", NSPrivacyAccessedAPITypeReasons: ["CA92.1"] },
          { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp", NSPrivacyAccessedAPITypeReasons: ["C617.1"] },
          { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategorySystemBootTime", NSPrivacyAccessedAPITypeReasons: ["35F9.1"] },
          { NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryDiskSpace", NSPrivacyAccessedAPITypeReasons: ["E174.1"] },
        ],
      },
    },
    android: {
      package: staging ? "com.izymoto.client.staging" : "com.izymoto.client",
      // La session Firebase (AsyncStorage) ne doit pas partir dans la sauvegarde Google.
      allowBackup: false,
      // Position au premier plan seulement (M4c-0 : FINE et COARSE autorisées pour centrer la carte et pré-remplir
      // le départ) ; jamais en arrière-plan. Ni appareil photo, ni micro, ni accès aux fichiers : ces permissions
      // sont bloquées quelle que soit la dépendance qui les réintroduirait.
      blockedPermissions: [
        "android.permission.ACCESS_BACKGROUND_LOCATION",
        "android.permission.CAMERA",
        "android.permission.RECORD_AUDIO",
        "android.permission.READ_MEDIA_IMAGES",
        "android.permission.READ_MEDIA_VIDEO",
        "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        // Gabarit Expo : « afficher par-dessus d'autres applis », réservé au menu de développement (builds debug).
        "android.permission.SYSTEM_ALERT_WINDOW",
      ],
      // Fichier google-services.json (notifications Android, FCM) : fourni par EAS en variable
      // de type fichier, jamais dans le dépôt.
      ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
      // Google Maps (Android) : clé fournie au build seulement ; iOS utilise Apple Maps (aucune clé).
      ...(googleMapsAndroidKey ? { config: { googleMaps: { apiKey: googleMapsAndroidKey } } } : {}),
      // Liens d'application /t/{jeton} (M4e) : vérifiés par assetlinks.json du serveur (empreinte de la clé de signature).
      ...(host
        ? {
            intentFilters: [
              {
                action: "VIEW",
                autoVerify: true,
                data: [{ scheme: "https", host, pathPrefix: "/t/" }],
                category: ["BROWSABLE", "DEFAULT"],
              },
            ],
          }
        : {}),
    },
    plugins: [
      "./plugins/withReleaseLintDisabled",
      "expo-router",
      // SMS de vérification du téléphone (M4b2, D-034) : module natif Firebase Authentication. Android : copie le
      // google-services.json (variable EAS GOOGLE_SERVICES_JSON, obligatoire pour compiler). iOS : exige ios.googleServicesFile
      // (GOOGLE_SERVICE_INFO_PLIST) et des frameworks dynamiques : voir mobile/README.md, « Vérification du téléphone ».
      "@react-native-firebase/app",
      "@react-native-firebase/auth",
      "expo-apple-authentication",
      "expo-notifications",
      // Paiement (M4d) : Google Pay activé (Android). Apple Pay plus tard (D-034) : aucun merchantIdentifier iOS.
      ["@stripe/stripe-react-native", { enableGooglePay: true }],
      // Position au premier plan seulement (« pendant l'utilisation »), pour localiser le client au départ.
      // Aucune permission « toujours », aucun mode d'arrière-plan, aucun service de premier plan.
      [
        "expo-location",
        {
          locationWhenInUsePermission: "Izymoto utilise votre position pour vous localiser au départ de votre course.",
          locationAlwaysAndWhenInUsePermission: false,
          locationAlwaysPermission: false,
          motionUsagePermission: false,
          locationFullAccuracyPermission: false,
          isIosBackgroundLocationEnabled: false,
          isAndroidBackgroundLocationEnabled: false,
          isAndroidForegroundServiceEnabled: false,
        },
      ],
      // Sans identifiant client iOS (ex. CI), le plugin Google est omis : la configuration reste valide.
      ...(googleIosUrlScheme
        ? ([["@react-native-google-signin/google-signin", { iosUrlScheme: googleIosUrlScheme }]] as [string, object][])
        : []),
    ],
    extra: {
      ...(projectId ? { eas: { projectId } } : {}),
      // Profil de compilation, relu à l'exécution par le même garde-fou.
      buildProfile: process.env.EAS_BUILD_PROFILE ?? null,
      // Variante, relue à l'exécution (cohérence avec le canal de mises à jour et l'environnement).
      appVariant: variant,
      // Carte Android disponible ? (booléen seulement : la clé n'est jamais copiée dans la configuration publique.)
      mapsAndroidKeyConfigured: Boolean(googleMapsAndroidKey),
    },
  };
};
