import { describe, expect, it } from "vitest";
import { assertNonProductionConfig, nonProductionConfigProblems } from "../config-guard";

const staging = { firebaseProjectId: "izymoto-staging-1dec9", apiBaseUrl: "https://izymoto-staging.vercel.app" };

describe("garde-fou preview / development", () => {
  it("staging accepté", () => {
    expect(nonProductionConfigProblems({ profile: "preview", ...staging })).toEqual([]);
    expect(nonProductionConfigProblems({ profile: "development", ...staging })).toEqual([]);
    expect(() => assertNonProductionConfig({ profile: "preview", ...staging })).not.toThrow();
  });

  it("projet Firebase de production refusé", () => {
    for (const profile of ["preview", "development"]) {
      expect(() => assertNonProductionConfig({ profile, firebaseProjectId: "izymoto", apiBaseUrl: staging.apiBaseUrl })).toThrow(/PROJECT_ID/);
    }
    expect(nonProductionConfigProblems({ profile: "preview", firebaseProjectId: " Izymoto ", apiBaseUrl: staging.apiBaseUrl })).toHaveLength(1);
  });

  it("serveur de production refusé (variantes comprises)", () => {
    for (const url of ["https://izymoto.com", "https://izymoto.com/", "HTTPS://IZYMOTO.COM", "https://www.izymoto.com"]) {
      expect(() => assertNonProductionConfig({ profile: "preview", firebaseProjectId: staging.firebaseProjectId, apiBaseUrl: url })).toThrow(/API_BASE_URL/);
    }
  });

  it("les deux erreurs sont signalées ensemble", () => {
    expect(nonProductionConfigProblems({ profile: "preview", firebaseProjectId: "izymoto", apiBaseUrl: "https://izymoto.com" })).toHaveLength(2);
  });

  it("le profil production n'est pas concerné (sa propre garde existe dans app.config.ts)", () => {
    expect(nonProductionConfigProblems({ profile: "production", firebaseProjectId: "izymoto", apiBaseUrl: "https://izymoto.com" })).toEqual([]);
    expect(nonProductionConfigProblems({ profile: undefined, firebaseProjectId: "izymoto", apiBaseUrl: "https://izymoto.com" })).toEqual([]);
  });
});
