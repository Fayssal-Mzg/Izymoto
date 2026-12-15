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
  it("aucun lien universel ni intentFilters izymoto.com", () => {
    expect(config.android?.intentFilters).toBeUndefined();
    expect(config.ios?.associatedDomains).toBeUndefined();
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
  it("aucune position, caméra, micro, fichiers ni superposition", () => {
    for (const p of [
      "ACCESS_BACKGROUND_LOCATION",
      "ACCESS_FINE_LOCATION",
      "ACCESS_COARSE_LOCATION",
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
  it("aucun plugin de position ni de caméra", () => {
    const names = (build(STAGING).plugins ?? []).map((p) => (Array.isArray(p) ? p[0] : p));
    expect(names).toEqual(expect.arrayContaining(["expo-router", "expo-apple-authentication", "expo-notifications"]));
    expect(names.filter((n) => /location|image-picker|camera|task-manager/.test(String(n)))).toEqual([]);
  });
});
