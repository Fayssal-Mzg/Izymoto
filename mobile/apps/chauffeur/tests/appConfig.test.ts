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
    for (const p of ["RECORD_AUDIO", "READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "READ_MEDIA_VISUAL_USER_SELECTED", "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "ACCESS_BACKGROUND_LOCATION"]) {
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
