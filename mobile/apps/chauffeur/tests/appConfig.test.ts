import { describe, expect, it } from "vitest";
import appConfig from "../app.config";

// Non-régression de la configuration de position (lot M3b) : aucune permission « en arrière-plan », aucune
// clé iOS « Toujours ».
const config = appConfig({ config: {} } as never);
type Plugin = string | [string, Record<string, unknown>];
const plugins = (config.plugins ?? []) as Plugin[];
const locationPlugin = plugins.find((p) => Array.isArray(p) && p[0] === "expo-location") as [string, Record<string, unknown>] | undefined;

describe("configuration de la position", () => {
  it("ACCESS_BACKGROUND_LOCATION bloquée sur Android", () => {
    expect(config.android?.blockedPermissions).toContain("android.permission.ACCESS_BACKGROUND_LOCATION");
  });

  it("plugin expo-location : service de premier plan, pas de position en arrière-plan sur Android", () => {
    expect(locationPlugin).toBeDefined();
    const options = locationPlugin![1];
    expect(options.isAndroidBackgroundLocationEnabled).toBe(false);
    expect(options.isAndroidForegroundServiceEnabled).toBe(true);
    expect(options.isIosBackgroundLocationEnabled).toBe(true);
  });

  it("iOS : seulement « Lorsque l'app est active » (textes « Toujours » retirés)", () => {
    const options = locationPlugin![1];
    expect(typeof options.locationWhenInUsePermission).toBe("string");
    expect(options.locationAlwaysAndWhenInUsePermission).toBe(false);
    expect(options.locationAlwaysPermission).toBe(false);
    expect(options.motionUsagePermission).toBe(false);
    const plist = Object.keys(config.ios?.infoPlist ?? {});
    expect(plist.filter((k) => /Always/i.test(k))).toEqual([]);
  });

  it("expo-task-manager présent ; position précise déclarée dans le manifeste de confidentialité iOS", () => {
    expect(plugins).toContain("expo-task-manager");
    const types = (config.ios?.privacyManifests?.NSPrivacyCollectedDataTypes ?? []) as { NSPrivacyCollectedDataType: string; NSPrivacyCollectedDataTypeTracking: boolean; NSPrivacyCollectedDataTypeLinked: boolean }[];
    const precise = types.find((t) => t.NSPrivacyCollectedDataType === "NSPrivacyCollectedDataTypePreciseLocation");
    expect(precise).toMatchObject({ NSPrivacyCollectedDataTypeTracking: false, NSPrivacyCollectedDataTypeLinked: true });
  });
});

// Documents du chauffeur (lot M3c) : appareil photo, galerie et PDF, sans autre permission.
describe("configuration des documents", () => {
  const imagePicker = plugins.find((p) => Array.isArray(p) && p[0] === "expo-image-picker") as [string, Record<string, unknown>] | undefined;

  it("expo-image-picker : textes en français, pas de micro", () => {
    expect(imagePicker).toBeDefined();
    const options = imagePicker![1];
    expect(options.cameraPermission).toMatch(/appareil photo pour photographier vos documents/);
    expect(options.photosPermission).toMatch(/choisissiez l'image d'un de vos documents/);
    expect(options.microphonePermission).toBe(false);
  });

  it("expo-document-picker sans option (pas d'iCloud) et aucun usage iCloud déclaré", () => {
    expect(plugins).toContain("expo-document-picker");
    expect(config.ios?.usesIcloudStorage).toBeUndefined();
  });

  it("Android : micro, galerie entière, vidéos et stockage bloqués ; la localisation en arrière-plan aussi", () => {
    const blocked = config.android?.blockedPermissions ?? [];
    for (const p of ["RECORD_AUDIO", "READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "READ_MEDIA_VISUAL_USER_SELECTED", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "ACCESS_BACKGROUND_LOCATION", "SYSTEM_ALERT_WINDOW"]) {
      expect(blocked).toContain(`android.permission.${p}`);
    }
    // CAMERA est la seule permission ajoutée par le lot : elle ne doit pas être bloquée.
    expect(blocked).not.toContain("android.permission.CAMERA");
  });

  it("manifeste de confidentialité iOS : photos et contenu utilisateur, liés, sans pistage", () => {
    const types = (config.ios?.privacyManifests?.NSPrivacyCollectedDataTypes ?? []) as { NSPrivacyCollectedDataType: string; NSPrivacyCollectedDataTypeTracking: boolean; NSPrivacyCollectedDataTypeLinked: boolean; NSPrivacyCollectedDataTypePurposes: string[] }[];
    for (const name of ["NSPrivacyCollectedDataTypePhotosorVideos", "NSPrivacyCollectedDataTypeOtherUserContent"]) {
      expect(types.find((t) => t.NSPrivacyCollectedDataType === name)).toMatchObject({
        NSPrivacyCollectedDataTypeLinked: true,
        NSPrivacyCollectedDataTypeTracking: false,
        NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
      });
    }
    expect(config.ios?.privacyManifests?.NSPrivacyTracking).toBe(false);
  });
});

// --- Variantes staging / prod (lot M3-variant-staging) ---------------------------------------------------------
const PROD_ENV: Record<string, string> = {
  APP_VARIANT: "prod",
  EAS_BUILD_PROFILE: "production",
  EAS_PROJECT_ID: "00000000-0000-0000-0000-000000000000",
  EXPO_PUBLIC_API_BASE_URL: "https://izymoto.com",
  EXPO_PUBLIC_FIREBASE_API_KEY: "fake-key",
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto.firebaseapp.com",
  EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET: "izymoto.firebasestorage.app",
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto",
  EXPO_PUBLIC_FIREBASE_APP_ID: "1:1:web:1",
  EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: "web.apps.googleusercontent.com",
  EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: "ios123.apps.googleusercontent.com",
};
const STAGING_ENV: Record<string, string> = {
  ...PROD_ENV,
  APP_VARIANT: "staging",
  EAS_BUILD_PROFILE: "preview",
  EXPO_PUBLIC_API_BASE_URL: "https://izymoto-staging.vercel.app",
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto-staging-1dec9",
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto-staging-1dec9.firebaseapp.com",
  EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET: "izymoto-staging-1dec9.firebasestorage.app",
};
const KEYS = [...new Set([...Object.keys(PROD_ENV), "GOOGLE_SERVICES_JSON"])];

function build(env: Record<string, string | undefined>) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  try {
    for (const k of KEYS) {
      const v = env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    return appConfig({ config: {} } as never);
  } finally {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

describe("variante prod : identité de production inchangée", () => {
  const prod = build(PROD_ENV);
  it("champs clés", () => {
    expect(prod.name).toBe("Izymoto Chauffeur");
    expect(prod.slug).toBe("izymoto-chauffeur");
    expect(prod.scheme).toBe("izymoto-chauffeur");
    expect(prod.android?.package).toBe("com.izymoto.chauffeur");
    expect(prod.ios?.bundleIdentifier).toBe("com.izymoto.chauffeur");
    expect(prod.ios?.associatedDomains).toEqual(["applinks:izymoto.com"]);
    const filters = prod.android?.intentFilters ?? [];
    expect(filters).toHaveLength(1);
    expect(filters[0]?.autoVerify).toBe(true);
    const data = [filters[0]?.data ?? []].flat();
    expect(data.every((d) => d.scheme === "https" && d.host === "izymoto.com")).toBe(true);
    expect(prod.android?.allowBackup).toBe(false);
    expect(prod.android?.blockedPermissions).toEqual(
      ["ACCESS_BACKGROUND_LOCATION", "RECORD_AUDIO", "READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "READ_MEDIA_VISUAL_USER_SELECTED", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "SYSTEM_ALERT_WINDOW"].map((p) => `android.permission.${p}`),
    );
    expect((prod.extra as { appVariant: string }).appVariant).toBe("prod");
  });
});

describe("variante staging : identité distincte, reste identique", () => {
  const prod = build(PROD_ENV);
  const staging = build(STAGING_ENV);
  it("identifiants, nom et schéma", () => {
    expect(staging.name).toBe("Izymoto Chauffeur (staging)");
    expect(staging.slug).toBe("izymoto-chauffeur");
    expect(staging.scheme).toBe("izymoto-chauffeur-staging");
    expect(staging.android?.package).toBe("com.izymoto.chauffeur.staging");
    expect(staging.ios?.bundleIdentifier).toBe("com.izymoto.chauffeur.staging");
    expect((staging.extra as { appVariant: string }).appVariant).toBe("staging");
  });
  it("aucun lien https izymoto.com : pas d'intentFilters, pas de associatedDomains", () => {
    expect(staging.android?.intentFilters).toBeUndefined();
    expect(staging.ios?.associatedDomains).toBeUndefined();
    expect(JSON.stringify(staging)).not.toMatch(/applinks|autoVerify/);
  });
  it("tout le reste est identique à la production (plugins, permissions, manifeste, projet EAS)", () => {
    const expected = structuredClone(prod) as typeof prod;
    expected.name = staging.name;
    expected.scheme = staging.scheme;
    expected.android = { ...expected.android, package: "com.izymoto.chauffeur.staging" };
    delete expected.android.intentFilters;
    expected.ios = { ...expected.ios, bundleIdentifier: "com.izymoto.chauffeur.staging" };
    delete expected.ios.associatedDomains;
    expected.extra = { ...expected.extra, buildProfile: "preview", appVariant: "staging" };
    expect(staging).toEqual(expected);
  });
  it("googleServicesFile (GOOGLE_SERVICES_JSON) transmis dans les deux variantes", () => {
    expect(build({ ...STAGING_ENV, GOOGLE_SERVICES_JSON: "/tmp/g.json" }).android?.googleServicesFile).toBe("/tmp/g.json");
    expect(build({ ...PROD_ENV, GOOGLE_SERVICES_JSON: "/tmp/g.json" }).android?.googleServicesFile).toBe("/tmp/g.json");
  });
});

describe("app.config : refus des mélanges", () => {
  it("profil EAS sans APP_VARIANT", () => {
    for (const profile of ["production", "preview", "development"]) {
      expect(() => build({ ...STAGING_ENV, EAS_BUILD_PROFILE: profile, APP_VARIANT: undefined })).toThrow(/APP_VARIANT est obligatoire/);
    }
  });
  it("APP_VARIANT invalide", () => {
    expect(() => build({ ...STAGING_ENV, APP_VARIANT: "production" })).toThrow(/invalide/);
  });
  it("hors EAS : variante absente = staging (défaut sûr)", () => {
    const c = build({ APP_VARIANT: undefined, EAS_BUILD_PROFILE: undefined });
    expect(c.android?.package).toBe("com.izymoto.chauffeur.staging");
  });
  it("hors EAS : défaut staging + environnement de production = refus", () => {
    expect(() => build({ ...PROD_ENV, APP_VARIANT: undefined, EAS_BUILD_PROFILE: undefined })).toThrow(/staging vise/);
  });
  it("staging + production (profil, projet Firebase ou serveur)", () => {
    expect(() => build({ ...STAGING_ENV, EAS_BUILD_PROFILE: "production" })).toThrow(/incompatible/);
    expect(() => build({ ...STAGING_ENV, EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto" })).toThrow(/projet Firebase de production/);
    expect(() => build({ ...STAGING_ENV, EXPO_PUBLIC_API_BASE_URL: "https://izymoto.com" })).toThrow(/serveur de production/);
  });
  it("staging avec domaine d'authentification ou stockage de production", () => {
    expect(() => build({ ...STAGING_ENV, EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto.firebaseapp.com" })).toThrow(/domaine d'authentification de production/);
    expect(() => build({ ...STAGING_ENV, EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET: "izymoto.appspot.com" })).toThrow(/stockage de production/);
  });
  it("prod avec domaine d'authentification ou stockage de test", () => {
    expect(() => build({ ...PROD_ENV, EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto-staging-1dec9.firebaseapp.com" })).toThrow(/prod exige le domaine/);
    expect(() => build({ ...PROD_ENV, EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET: "izymoto-staging-1dec9.firebasestorage.app" })).toThrow(/prod exige le stockage/);
  });
  it("prod + autre profil ou variables de test", () => {
    expect(() => build({ ...PROD_ENV, EAS_BUILD_PROFILE: "preview" })).toThrow(/incompatible/);
    expect(() => build({ ...PROD_ENV, EAS_BUILD_PROFILE: "development" })).toThrow(/incompatible/);
    expect(() => build({ ...PROD_ENV, EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto-staging-1dec9" })).toThrow(/prod exige le projet/);
    expect(() => build({ ...PROD_ENV, EXPO_PUBLIC_API_BASE_URL: "https://izymoto-staging.vercel.app" })).toThrow(/prod exige EXPO_PUBLIC_API_BASE_URL/);
  });
  it("production avec variante staging, preview/development avec variante prod", () => {
    expect(() => build({ ...PROD_ENV, APP_VARIANT: "staging" })).toThrow(/incompatible|staging vise/);
    expect(() => build({ ...STAGING_ENV, APP_VARIANT: "prod" })).toThrow(/incompatible/);
  });
});
