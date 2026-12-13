import type { ConfigContext, ExpoConfig } from "expo/config";
import { assertVariantConfig, resolveAppVariant } from "./config-guard";

// Configuration de l'appli Chauffeur (D-018). Aucune valeur propre à un compte n'est écrite
// ici : identifiant de projet EAS, identifiants Google, etc. viennent de variables
// d'environnement (voir mobile/.env.example et mobile/README.md). Aucun secret.

const SUFFIX = ".apps.googleusercontent.com";
const iosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? "";
// Schéma d'URL de retour Google (iOS) : identifiant client iOS « inversé ».
const googleIosUrlScheme = iosClientId.endsWith(SUFFIX)
  ? `com.googleusercontent.apps.${iosClientId.slice(0, -SUFFIX.length)}`
  : undefined;

const projectId = process.env.EAS_PROJECT_ID || undefined;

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
];

export default ({ config }: ConfigContext): ExpoConfig => {
  // Variante (APP_VARIANT, eas.json) : staging = identité distincte (package, schéma, sans liens izymoto.com),
  // prod = identité de production. Le garde-fou refuse tout mélange variante / profil / environnement :
  // staging ne vise jamais la production, prod ne part jamais avec un autre profil ni des variables de test.
  // Voir mobile/README.md, « Variante staging ».
  const variant = resolveAppVariant({ variant: process.env.APP_VARIANT, profile: process.env.EAS_BUILD_PROFILE });
  assertVariantConfig({
    variant,
    profile: process.env.EAS_BUILD_PROFILE,
    firebaseProjectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
    apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL,
    authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
    storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
  });
  const staging = variant === "staging";

  if (process.env.EAS_BUILD_PROFILE === "production") {
    const missing = REQUIRED_FOR_PRODUCTION.filter((name) => !process.env[name]);
    if (missing.length > 0) throw new Error(`Variables manquantes pour la production : ${missing.join(", ")}`);
    if (process.env.EXPO_PUBLIC_API_BASE_URL !== "https://izymoto.com") {
      throw new Error("EXPO_PUBLIC_API_BASE_URL doit valoir exactement https://izymoto.com pour la production.");
    }
  }

  return {
    ...config,
    name: staging ? "Izymoto Chauffeur (staging)" : "Izymoto Chauffeur",
    slug: "izymoto-chauffeur",
    owner: "izymoto",
    version: "1.0.0",
    scheme: staging ? "izymoto-chauffeur-staging" : "izymoto-chauffeur",
    orientation: "portrait",
    userInterfaceStyle: "light",
    runtimeVersion: { policy: "appVersion" },
    ...(projectId
      ? { updates: { url: `https://u.expo.dev/${projectId}`, fallbackToCacheTimeout: 0 } }
      : {}),
    ios: {
      bundleIdentifier: staging ? "com.izymoto.chauffeur.staging" : "com.izymoto.chauffeur",
      supportsTablet: false,
      usesAppleSignIn: true,
      // Staging : aucun lien universel, sinon l'appli de test revendiquerait les liens de production.
      ...(staging ? {} : { associatedDomains: ["applinks:izymoto.com"] }),
      infoPlist: {
        // Chiffrement standard uniquement (HTTPS) : pas de déclaration d'export à fournir.
        ITSAppUsesNonExemptEncryption: false,
      },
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
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeUserID",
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
          {
            // Position précise du chauffeur, partagée avec le client pendant la course seulement (lot M3b).
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypePreciseLocation",
            NSPrivacyCollectedDataTypeLinked: true,
            NSPrivacyCollectedDataTypeTracking: false,
            NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
          },
          {
            // Photos des documents du chauffeur (lot M3c).
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypePhotosorVideos",
            NSPrivacyCollectedDataTypeLinked: true,
            NSPrivacyCollectedDataTypeTracking: false,
            NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
          },
          {
            // Documents PDF (RIB, assurance…) envoyés par le chauffeur (lot M3c).
            NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeOtherUserContent",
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
      package: staging ? "com.izymoto.chauffeur.staging" : "com.izymoto.chauffeur",
      // La session Firebase (AsyncStorage) ne doit pas partir dans la sauvegarde Google.
      allowBackup: false,
      // Position : jamais « en arrière-plan » (ACCESS_BACKGROUND_LOCATION) ; le partage passe par un service de
      // premier plan avec notification, démarré appli ouverte (lot M3b). Garde-fou contre une dépendance qui
      // réintroduirait la permission.
      // Documents (lot M3c) : seule CAMERA s'ajoute (prise de photo). Le sélecteur de photos du système (Android)
      // n'exige aucun accès aux fichiers : l'accès à la galerie entière, aux vidéos et au micro est bloqué, quelle
      // que soit la dépendance qui le demanderait.
      blockedPermissions: [
        "android.permission.ACCESS_BACKGROUND_LOCATION",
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
      // Staging : pas de liens https izymoto.com (voir associatedDomains).
      ...(staging ? {} : { intentFilters: [
        {
          action: "VIEW",
          autoVerify: true,
          // Espace chauffeur uniquement : /chauffeur/inscription reste sur le site.
          data: [
            { scheme: "https", host: "izymoto.com", path: "/chauffeur" },
            { scheme: "https", host: "izymoto.com", pathPrefix: "/chauffeur/courses" },
            { scheme: "https", host: "izymoto.com", pathPrefix: "/chauffeur/mes-courses" },
            { scheme: "https", host: "izymoto.com", pathPrefix: "/chauffeur/profil" },
            { scheme: "https", host: "izymoto.com", pathPrefix: "/chauffeur/connexion" },
          ],
          category: ["BROWSABLE", "DEFAULT"],
        },
      ] }),
    },
    plugins: [
      "expo-router",
      "expo-apple-authentication",
      "expo-notifications",
      // Position du chauffeur pendant la course (lot M3b, D-023). iOS : « Lorsque l'app est active » + mode
      // d'arrière-plan `location` (suffisant pour expo-location, pas de « Toujours » : textes « Toujours » et
      // mouvement retirés). Android : service de premier plan, sans ACCESS_BACKGROUND_LOCATION.
      [
        "expo-location",
        {
          locationWhenInUsePermission:
            "Pendant une course que vous avez acceptée, Izymoto transmet votre position au client de cette course pour qu'il suive votre arrivée. Le partage s'arrête automatiquement à la fin de la course.",
          locationAlwaysAndWhenInUsePermission: false,
          locationAlwaysPermission: false,
          motionUsagePermission: false,
          locationFullAccuracyPermission: false,
          isIosBackgroundLocationEnabled: true,
          isAndroidBackgroundLocationEnabled: false,
          isAndroidForegroundServiceEnabled: true,
        },
      ],
      "expo-task-manager",
      // Documents du chauffeur (lot M3c, D-023) : photo (caméra ou galerie) et PDF. Pas de micro. Le sélecteur
      // de documents est sans iCloud (aucune option, aucun droit supplémentaire).
      [
        "expo-image-picker",
        {
          cameraPermission:
            "Izymoto Chauffeur utilise l'appareil photo pour photographier vos documents (permis, carte grise, assurance…) et les transmettre à Izymoto pour la validation de votre compte.",
          photosPermission: "Izymoto Chauffeur accède à vos photos pour que vous choisissiez l'image d'un de vos documents.",
          microphonePermission: false,
        },
      ],
      "expo-document-picker",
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
    },
  };
};
