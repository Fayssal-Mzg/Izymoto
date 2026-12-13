import { afterEach, describe, expect, it, vi } from "vitest";
import appConfig from "../../../apps/chauffeur/app.config";
import { GET as aasaGet } from "../../../../app/.well-known/apple-app-site-association/route";
import { parseDeepLink } from "../src/deepLinks";

// Cohérence entre trois listes de chemins : parseur (liste blanche de l'appli), intent filters
// Android (app.config.ts) et fichier d'association iOS servi par le site.

type AndroidData = { scheme: string; host: string; path?: string; pathPrefix?: string };
type AasaComponent = { "/": string; exclude?: boolean };

afterEach(() => vi.unstubAllEnvs());

// Les liens https n'existent que dans la variante prod (la variante staging n'en déclare aucun).
const config = (() => {
  const keys = ["APP_VARIANT", "EAS_BUILD_PROFILE", "EXPO_PUBLIC_FIREBASE_PROJECT_ID", "EXPO_PUBLIC_API_BASE_URL", "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN"] as const;
  const saved = keys.map((k) => process.env[k]);
  try {
    process.env.APP_VARIANT = "prod";
    delete process.env.EAS_BUILD_PROFILE;
    process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID = "izymoto";
    process.env.EXPO_PUBLIC_API_BASE_URL = "https://izymoto.com";
    process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN = "izymoto.firebaseapp.com";
    return appConfig({ config: {} as never, projectRoot: "", staticConfigPath: null, packageJsonPath: null });
  } finally {
    keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
  }
})();
const androidData: AndroidData[] = (config.android?.intentFilters ?? []).flatMap((f) => (f.data ?? []) as AndroidData[]);

async function aasaComponents(): Promise<AasaComponent[]> {
  vi.stubEnv("APPLE_TEAM_ID", "ABCDE12345");
  const res = aasaGet();
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/json");
  const body = (await res.json()) as { applinks: { details: { appIDs: string[]; components: AasaComponent[] }[] } };
  expect(body.applinks.details[0]!.appIDs).toEqual([`ABCDE12345.${config.ios?.bundleIdentifier}`]);
  return body.applinks.details[0]!.components;
}

// Motifs AASA : « * » = tout, « ? » = un caractère ; la première règle qui correspond décide.
const globToRe = (g: string) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
const iosMatches = (components: AasaComponent[], path: string): boolean => {
  for (const c of components) if (globToRe(c["/"]).test(path)) return !c.exclude;
  return false;
};
const androidMatches = (path: string): boolean =>
  androidData.some((d) => d.scheme === "https" && d.host === "izymoto.com" && ((d.path !== undefined && path === d.path) || (d.pathPrefix !== undefined && path.startsWith(d.pathPrefix))));

const ID = "AbC123";
const PROBES = [
  "/", "/chauffeur", "/chauffeur/", "/chauffeur/profil", "/chauffeur/connexion", "/chauffeur/courses", `/chauffeur/courses/${ID}`,
  "/chauffeur/mes-courses", `/chauffeur/mes-courses/${ID}`, "/chauffeur/inscription", "/chauffeur/inscription/", "/chauffeur/inscription/etape-2",
  "/chauffeur/inscriptionx", "/chauffeur/inconnu", "/profil", "/admin", "/admin/courses", "/entreprise/invitation/abc", "/paiement/confirmer/abc",
  "/moto-taxi-paris", "/api/push/register",
];

describe("liens universels : parseur, intent filters Android, fichier iOS", () => {
  it("le schéma de l'appli et les domaines associés correspondent au parseur", () => {
    expect(config.scheme).toBe("izymoto-chauffeur");
    expect(parseDeepLink(`${config.scheme}://profil`)).toBe("/profil");
    expect(config.ios?.associatedDomains).toEqual(["applinks:izymoto.com"]);
    expect([...new Set(androidData.map((d) => d.host))]).toEqual(["izymoto.com"]);
    expect([...new Set(androidData.map((d) => d.scheme))]).toEqual(["https"]);
    expect(config.android?.package).toBe(config.ios?.bundleIdentifier);
  });

  it("tout chemin que le parseur ouvre dans l'appli est associé sur iOS ET Android", async () => {
    const components = await aasaComponents();
    for (const p of PROBES) {
      const target = parseDeepLink(`https://izymoto.com${p}`);
      if (target !== "/") {
        expect(iosMatches(components, p), `iOS doit associer ${p}`).toBe(true);
        expect(androidMatches(p), `Android doit associer ${p}`).toBe(true);
      }
    }
  });

  it("aucun chemin d'inscription chauffeur n'est associé (iOS et Android) ni ouvert par le parseur", async () => {
    const components = await aasaComponents();
    for (const p of ["/chauffeur/inscription", "/chauffeur/inscription/", "/chauffeur/inscription/etape-2", "/chauffeur/inscription?x=1", "/chauffeur/inscription#a"]) {
      expect(iosMatches(components, p), `iOS ${p}`).toBe(false);
      expect(androidMatches(p), `Android ${p}`).toBe(false);
      expect(parseDeepLink(`https://izymoto.com${p}`)).toBe("/");
    }
  });

  it("aucun chemin hors /chauffeur n'est associé", async () => {
    const components = await aasaComponents();
    for (const p of PROBES.filter((x) => !x.startsWith("/chauffeur"))) {
      expect(iosMatches(components, p), `iOS ${p}`).toBe(false);
      expect(androidMatches(p), `Android ${p}`).toBe(false);
    }
  });

  it("l'exclusion de l'inscription passe avant les motifs larges dans le fichier iOS", async () => {
    const components = await aasaComponents();
    const exclude = components.findIndex((c) => c.exclude);
    const broad = components.findIndex((c) => !c.exclude);
    expect(exclude).toBeGreaterThanOrEqual(0);
    expect(exclude).toBeLessThan(broad);
  });

  it("iOS et Android associent les mêmes chemins de la liste (hors cas documentés)", async () => {
    const components = await aasaComponents();
    const diffs = PROBES.filter((p) => iosMatches(components, p) !== androidMatches(p));
    expect(diffs).toEqual([]);
  });
});
