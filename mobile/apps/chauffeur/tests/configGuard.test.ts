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

describe("garde-fou : analyse de l'URL et canal de mises à jour", () => {
  const base = { firebaseProjectId: "izymoto-staging-1dec9" };
  const stagingUrl = "https://izymoto-staging.vercel.app";
  const problems = (apiBaseUrl: string, extra: { profile?: string; channel?: string | null } = { profile: "preview" }) =>
    nonProductionConfigProblems({ ...base, apiBaseUrl, ...extra });

  it("hôte izymoto.com ou sous-domaine, quels que soient schéma, port, chemin, requête, point final, casse", () => {
    for (const url of [
      "http://izymoto.com",
      "https://izymoto.com:443",
      "https://izymoto.com.",
      "https://izymoto.com/api?x=1#h",
      "https://IZYMOTO.COM",
      "https://staging.izymoto.com",
      "https://a.b.izymoto.com:8443/x",
      "https://user:pw@izymoto.com",
      "izymoto.com",
      "ftp://izymoto.com",
    ]) {
      expect(problems(url), url).toHaveLength(1);
    }
  });

  it("domaines voisins acceptés", () => {
    for (const url of ["https://izymoto.com.evil.app", "https://notizymoto.com", "https://izymoto.co", stagingUrl]) {
      expect(problems(url), url).toEqual([]);
    }
  });

  it("profil comparé en minuscules", () => {
    expect(problems("https://izymoto.com", { profile: "PREVIEW" })).toHaveLength(1);
    expect(problems("https://izymoto.com", { profile: " Development " })).toHaveLength(1);
  });

  it("canal de mises à jour preview / development avec config production : refus, même sans profil", () => {
    expect(problems("https://izymoto.com", { channel: "preview" })).toHaveLength(1);
    expect(problems("https://izymoto.com", { channel: "Development" })).toHaveLength(1);
    expect(nonProductionConfigProblems({ channel: "preview", firebaseProjectId: "izymoto", apiBaseUrl: stagingUrl })).toHaveLength(1);
  });

  it("canal production ou absent, sans profil gardé : pas concerné", () => {
    expect(problems("https://izymoto.com", { channel: "production" })).toEqual([]);
    expect(problems("https://izymoto.com", { channel: null })).toEqual([]);
  });
});
