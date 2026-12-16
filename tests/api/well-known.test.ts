// Lot M1a : fichiers d'association des liens universels (iOS / Android).
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as aasa } from "@/app/.well-known/apple-app-site-association/route";
import { GET as assetlinks } from "@/app/.well-known/assetlinks.json/route";

const FP1 = Array.from({ length: 32 }, (_, i) => (i * 7 % 256).toString(16).padStart(2, "0").toUpperCase()).join(":");
const FP2 = Array.from({ length: 32 }, (_, i) => ((i + 1) * 11 % 256).toString(16).padStart(2, "0").toUpperCase()).join(":");

afterEach(() => vi.unstubAllEnvs());

describe("/.well-known/apple-app-site-association", () => {
  it("avec APPLE_TEAM_ID : 200 JSON, chauffeur couvert, inscription exclue en premier", async () => {
    vi.stubEnv("APPLE_TEAM_ID", "ABCDE12345");
    const res = aasa();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const json = await res.json();
    expect(json.applinks.details[0].appIDs).toEqual(["ABCDE12345.com.izymoto.chauffeur"]);
    expect(json.applinks.details[0].components).toEqual([
      expect.objectContaining({ "/": "/chauffeur/inscription*", exclude: true }),
      { "/": "/chauffeur" },
      { "/": "/chauffeur/courses*" },
      { "/": "/chauffeur/mes-courses*" },
      { "/": "/chauffeur/profil*" },
      { "/": "/chauffeur/connexion*" },
    ]);
    expect(json).not.toHaveProperty("webcredentials");
  });

  it("sans APPLE_TEAM_ID : structure valide et vide", async () => {
    vi.stubEnv("APPLE_TEAM_ID", "");
    const res = aasa();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ applinks: { details: [] } });
  });

  it("APPLE_TEAM_ID mal formé (trop court / long, caractères interdits, injection) : ignoré, structure vide", async () => {
    for (const bad of ["pas-un-team-id", "ABC", "ABCDE123456", "ABCDE1234!", "ABCDE 1234", "ABCDE12345.evil", "ABCDE12345\n*"]) {
      vi.stubEnv("APPLE_TEAM_ID", bad);
      const res = aasa();
      expect(res.status, bad).toBe(200);
      expect(await res.json(), bad).toEqual({ applinks: { details: [] } });
    }
  });

  it("APPLE_TEAM_ID en minuscules ou avec espaces : normalisé en majuscules", async () => {
    vi.stubEnv("APPLE_TEAM_ID", "  abcde12345 ");
    expect((await aasa().json()).applinks.details[0].appIDs).toEqual(["ABCDE12345.com.izymoto.chauffeur"]);
  });

  it("l'exclusion de l'inscription chauffeur précèdes règles ouvertes (ordre = priorité)", async () => {
    vi.stubEnv("APPLE_TEAM_ID", "ABCDE12345");
    const comps = (await aasa().json()).applinks.details[0].components as Array<Record<string, unknown>>;
    const excl = comps.findIndex((c) => c["/"] === "/chauffeur/inscription*" && c.exclude === true);
    const first = comps.findIndex((c) => !c.exclude);
    expect(excl).toBeGreaterThanOrEqual(0);
    expect(first).toBeGreaterThan(excl);
    expect(comps.filter((c) => !c.exclude).every((c) => String(c["/"]).startsWith("/chauffeur"))).toBe(true);
  });
});

describe("/.well-known/assetlinks.json", () => {
  it("avec empreintes : 200 JSON, relation handle_all_urls, plusieurs empreintes", async () => {
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", `${FP1}, ${FP2.toLowerCase()}`);
    const res = assetlinks();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: "com.izymoto.chauffeur", sha256_cert_fingerprints: [FP1, FP2] },
      },
    ]);
  });

  it("sans variable : tableau vide valide", async () => {
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", "");
    const res = assetlinks();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  it("empreinte mal formée : ignorée, les valides voisines sont conservées", async () => {
    for (const bad of ["AA:BB", FP1.replace(/:/g, ""), FP1 + ":00", FP1.replace("00", "ZZ"), "n'importe quoi"]) {
      vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", bad);
      const res = assetlinks();
      expect(res.status, bad).toBe(200);
      expect(await res.json(), bad).toEqual([]);
    }
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", `AA:BB,${FP1}`);
    expect((await assetlinks().json())[0].target.sha256_cert_fingerprints).toEqual([FP1]);
  });
});

describe("appli Client (lot M4e) : liens /t/{jeton}", () => {
  it("AASA : entrée Client en plus du chauffeur (paquet de l'environnement courant), /t/* seulement, vue JSON exclue", async () => {
    vi.stubEnv("APPLE_TEAM_ID", "ABCDE12345");
    const details = (await aasa().json()).applinks.details;
    expect(details).toHaveLength(2);
    expect(details[0].appIDs).toEqual(["ABCDE12345.com.izymoto.chauffeur"]);
    expect(details[1].appIDs).toEqual(["ABCDE12345.com.izymoto.client.staging"]);
    expect(details[1].components).toEqual([expect.objectContaining({ "/": "/t/*/vue", exclude: true }), expect.objectContaining({ "/": "/t/*" })]);
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await aasa().json()).applinks.details[1].appIDs).toEqual(["ABCDE12345.com.izymoto.client"]);
  });
  it("AASA : sans APPLE_TEAM_ID, toujours vide", async () => {
    vi.stubEnv("APPLE_TEAM_ID", "");
    expect(await aasa().json()).toEqual({ applinks: { details: [] } });
  });
  it("assetlinks : ANDROID_CLIENT_SIGNING_CERT_SHA256 ajoute le paquet Client de l'environnement sans toucher au chauffeur", async () => {
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", FP1);
    vi.stubEnv("ANDROID_CLIENT_SIGNING_CERT_SHA256", FP2.toLowerCase());
    const body = await assetlinks().json();
    expect(body.map((s: any) => s.target.package_name)).toEqual(["com.izymoto.chauffeur", "com.izymoto.client.staging"]);
    expect(body[0].target.sha256_cert_fingerprints).toEqual([FP1]);
    expect(body[1].target.sha256_cert_fingerprints).toEqual([FP2]);
    expect(body.every((s: any) => s.relation[0] === "delegate_permission/common.handle_all_urls")).toBe(true);
  });
  it("assetlinks : variable Client absente ou invalide -> aucune entrée Client ; chauffeur seul inchangé", async () => {
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", FP1);
    vi.stubEnv("ANDROID_CLIENT_SIGNING_CERT_SHA256", "AA:BB");
    expect((await assetlinks().json()).map((s: any) => s.target.package_name)).toEqual(["com.izymoto.chauffeur"]);
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", "");
    vi.stubEnv("ANDROID_CLIENT_SIGNING_CERT_SHA256", "");
    expect(await assetlinks().json()).toEqual([]);
  });
});
