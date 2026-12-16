import { afterEach, describe, expect, it } from "vitest";
import appConfig from "../app.config";

// Variables lues par app.config.ts : sauvegardées puis restaurées entre les tests.
const KEYS = [
  "APP_VARIANT",
  "EAS_BUILD_PROFILE",
  "EAS_PROJECT_ID",
  "EXPO_PUBLIC_API_BASE_URL",
  "EXPO_PUBLIC_FIREBASE_PROJECT_ID",
  "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN",
  "EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET",
] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const build = (env: Partial<Record<(typeof KEYS)[number], string>>) => {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  return appConfig({ config: {} } as never);
};

const STAGING = {
  APP_VARIANT: "staging",
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto-staging-1dec9",
  EXPO_PUBLIC_API_BASE_URL: "https://izymoto-staging.vercel.app",
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto-staging-1dec9.firebaseapp.com",
};
const PROD = {
  APP_VARIANT: "prod",
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto",
  EXPO_PUBLIC_API_BASE_URL: "https://izymoto.com",
  EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto.firebaseapp.com",
};

describe("variante staging", () => {
  const config = build(STAGING);
  it("identité staging", () => {
    expect(config.name).toBe("Izymoto (staging)");
    expect(config.slug).toBe("izymoto-client");
    expect(config.owner).toBe("izymoto");
    expect(config.scheme).toBe("izymoto-client-staging");
    expect(config.android?.package).toBe("com.izymoto.client.staging");
    expect(config.ios?.bundleIdentifier).toBe("com.izymoto.client.staging");
    expect(config.extra?.appVariant).toBe("staging");
  });
  it("liens universels /t/ vers le serveur de staging, jamais izymoto.com", () => {
    expect(config.ios?.associatedDomains).toEqual(["applinks:izymoto-staging.vercel.app"]);
    expect(config.android?.intentFilters).toEqual([
      { action: "VIEW", autoVerify: true, data: [{ scheme: "https", host: "izymoto-staging.vercel.app", pathPrefix: "/t/" }], category: ["BROWSABLE", "DEFAULT"] },
    ]);
    expect(JSON.stringify(config.android?.intentFilters)).not.toContain("izymoto.com");
  });
  it("sans base https : aucun lien universel", () => {
    const none = build({ ...STAGING, EXPO_PUBLIC_API_BASE_URL: "http://localhost:3000" });
    expect(none.android?.intentFilters).toBeUndefined();
    expect(none.ios?.associatedDomains).toBeUndefined();
  });
});

describe("variante prod", () => {
  const config = build(PROD);
  it("identité de production", () => {
    expect(config.name).toBe("Izymoto");
    expect(config.scheme).toBe("izymoto-client");
    expect(config.android?.package).toBe("com.izymoto.client");
    expect(config.ios?.bundleIdentifier).toBe("com.izymoto.client");
    expect(config.extra?.appVariant).toBe("prod");
  });
  it("liens universels /t/ vers izymoto.com seulement", () => {
    expect(config.ios?.associatedDomains).toEqual(["applinks:izymoto.com"]);
    expect(config.android?.intentFilters?.[0]?.data).toEqual([{ scheme: "https", host: "izymoto.com", pathPrefix: "/t/" }]);
  });
});

describe("variante par défaut hors EAS", () => {
  it("sans APP_VARIANT ni profil : staging", () => {
    expect(
      build({ EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto-staging-1dec9", EXPO_PUBLIC_API_BASE_URL: "https://izymoto-staging.vercel.app" }).extra?.appVariant
    ).toBe("staging");
  });
});

describe("mélanges refusés à la configuration", () => {
  it("staging avec les valeurs de production", () => {
    expect(() => build({ ...STAGING, EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto" })).toThrow(/Configuration refusée/);
    expect(() => build({ ...STAGING, EXPO_PUBLIC_API_BASE_URL: "https://izymoto.com" })).toThrow(/Configuration refusée/);
    expect(() => build({ ...STAGING, EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto.firebaseapp.com" })).toThrow(/Configuration refusée/);
    expect(() => build({ ...STAGING, EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET: "izymoto.appspot.com" })).toThrow(/Configuration refusée/);
  });
  it("prod avec les valeurs de staging", () => {
    expect(() => build({ ...PROD, EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto-staging-1dec9" })).toThrow(/Configuration refusée/);
    expect(() => build({ ...PROD, EXPO_PUBLIC_API_BASE_URL: "https://izymoto-staging.vercel.app" })).toThrow(/Configuration refusée/);
  });
  it("profil et variante incompatibles", () => {
    expect(() => build({ ...PROD, EAS_BUILD_PROFILE: "preview" })).toThrow(/incompatible/);
    expect(() => build({ ...STAGING, EAS_BUILD_PROFILE: "production" })).toThrow(/incompatible/);
  });
  it("profil EAS sans APP_VARIANT : refusé", () => {
    expect(() => build({ EAS_BUILD_PROFILE: "preview", EXPO_PUBLIC_API_BASE_URL: STAGING.EXPO_PUBLIC_API_BASE_URL })).toThrow(/APP_VARIANT est obligatoire/);
  });
  it("production : variables manquantes refusées", () => {
    expect(() => build({ ...PROD, EAS_BUILD_PROFILE: "production" })).toThrow(/Variables manquantes/);
  });
});

describe("permissions Android", () => {
  const blocked = build(STAGING).android?.blockedPermissions ?? [];
  it("aucune position en arrière-plan, caméra, micro, fichiers ni superposition", () => {
    for (const p of [
      "ACCESS_BACKGROUND_LOCATION",
      "CAMERA",
      "RECORD_AUDIO",
      "READ_MEDIA_IMAGES",
      "READ_MEDIA_VIDEO",
      "READ_EXTERNAL_STORAGE",
      "WRITE_EXTERNAL_STORAGE",
      "SYSTEM_ALERT_WINDOW",
    ]) {
      expect(blocked).toContain(`android.permission.${p}`);
    }
  });
  it("sauvegarde Google désactivée", () => {
    expect(build(STAGING).android?.allowBackup).toBe(false);
  });
  it("position au premier plan autorisée (départ de la course), jamais en arrière-plan", () => {
    const blocked = build(STAGING).android?.blockedPermissions ?? [];
    expect(blocked).not.toContain("android.permission.ACCESS_FINE_LOCATION");
    expect(blocked).not.toContain("android.permission.ACCESS_COARSE_LOCATION");
    expect(blocked).toContain("android.permission.ACCESS_BACKGROUND_LOCATION");
  });
  it("plugin de position : texte français, aucune permission « toujours », aucun arrière-plan", () => {
    const plugins = build(STAGING).plugins ?? [];
    const entry = plugins.find((p) => Array.isArray(p) && p[0] === "expo-location") as [string, Record<string, unknown>] | undefined;
    expect(entry).toBeDefined();
    const options = entry?.[1] ?? {};
    expect(String(options.locationWhenInUsePermission)).toContain("vous localiser au départ");
    expect(options.locationAlwaysAndWhenInUsePermission).toBe(false);
    expect(options.locationAlwaysPermission).toBe(false);
    expect(options.isIosBackgroundLocationEnabled).toBe(false);
    expect(options.isAndroidBackgroundLocationEnabled).toBe(false);
    expect(options.isAndroidForegroundServiceEnabled).toBe(false);
  });
  it("aucun plugin d'appareil photo, de tâches d'arrière-plan ni de sélecteur de fichiers", () => {
    const names = (build(STAGING).plugins ?? []).map((p) => (Array.isArray(p) ? p[0] : p));
    expect(names).toEqual(expect.arrayContaining(["expo-router", "expo-apple-authentication", "expo-notifications", "expo-location"]));
    expect(names.filter((n) => /image-picker|camera|task-manager|document-picker/.test(String(n)))).toEqual([]);
  });
});

describe("carte Google Maps (Android)", () => {
  const KEY = "GOOGLE_MAPS_ANDROID_API_KEY";
  afterEach(() => {
    delete process.env[KEY];
  });
  it("clé absente : aucune configuration de carte, la configuration reste valide", () => {
    delete process.env[KEY];
    const config = build(STAGING);
    expect(config.android?.config?.googleMaps).toBeUndefined();
    expect(config.extra?.mapsAndroidKeyConfigured).toBe(false);
  });
  it("clé fournie au build : lue dans android.config.googleMaps, jamais dans extra", () => {
    process.env[KEY] = "cle-de-test";
    const config = build(STAGING);
    expect(config.android?.config?.googleMaps?.apiKey).toBe("cle-de-test");
    expect(config.extra?.mapsAndroidKeyConfigured).toBe(true);
    expect(JSON.stringify(config.extra)).not.toContain("cle-de-test");
  });
});
