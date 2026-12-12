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
