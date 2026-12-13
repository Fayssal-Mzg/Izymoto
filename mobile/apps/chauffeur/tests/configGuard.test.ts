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

describe("garde-fou : URL illisible = refus", () => {
  const problems = (apiBaseUrl: string) => nonProductionConfigProblems({ profile: "preview", firebaseProjectId: "izymoto-staging-1dec9", apiBaseUrl });
  it("port invalide, schéma mal formé", () => {
    for (const url of ["https://izymoto.com:99999", "http:izymoto.com", "https:/izymoto.com", "izymoto.com:99999", "https://:::"]) {
      expect(problems(url), url).toHaveLength(1);
    }
  });
  it("variante staging : mêmes refus", () => {
    for (const url of ["https://izymoto.com:99999", "http:izymoto.com", "https:/izymoto.com"]) {
      expect(variantConfigProblems({ variant: "staging", profile: "preview", firebaseProjectId: "izymoto-staging-1dec9", apiBaseUrl: url }), url).toHaveLength(1);
    }
  });
  it("URL de staging et valeur vide restent acceptées", () => {
    expect(problems("https://izymoto-staging.vercel.app")).toEqual([]);
    expect(problems("http://localhost:3000")).toEqual([]);
    expect(problems("")).toEqual([]);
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

import { resolveAppVariant, variantConfigProblems, assertVariantConfig } from "../config-guard";

describe("variante : résolution", () => {
  it("valeurs admises, casse et espaces ignorés", () => {
    expect(resolveAppVariant({ variant: "staging", profile: "preview" })).toBe("staging");
    expect(resolveAppVariant({ variant: " PROD ", profile: "production" })).toBe("prod");
  });
  it("profil EAS sans variante : erreur", () => {
    expect(() => resolveAppVariant({ variant: undefined, profile: "preview" })).toThrow(/obligatoire/);
    expect(() => resolveAppVariant({ variant: "", profile: "production" })).toThrow(/obligatoire/);
  });
  it("valeur inconnue : erreur ; hors EAS sans variante : staging", () => {
    expect(() => resolveAppVariant({ variant: "production", profile: undefined })).toThrow(/invalide/);
    expect(resolveAppVariant({ variant: undefined, profile: undefined })).toBe("staging");
    expect(resolveAppVariant({ variant: "", profile: "" })).toBe("staging");
  });
});

describe("variante : cohérence variante / profil / canal / environnement", () => {
  const stg = { firebaseProjectId: "izymoto-staging-1dec9", apiBaseUrl: "https://izymoto-staging.vercel.app" };
  const prd = { firebaseProjectId: "izymoto", apiBaseUrl: "https://izymoto.com", authDomain: "izymoto.firebaseapp.com", storageBucket: "izymoto.firebasestorage.app" };
  const p = (i: Parameters<typeof variantConfigProblems>[0]) => variantConfigProblems(i);

  it("combinaisons valides", () => {
    expect(p({ variant: "staging", profile: "preview", channel: "preview", ...stg })).toEqual([]);
    expect(p({ variant: "staging", profile: "development", channel: "development", ...stg })).toEqual([]);
    expect(p({ variant: "prod", profile: "production", channel: "production", ...prd })).toEqual([]);
    expect(p({ variant: "staging", profile: undefined, channel: null, ...stg })).toEqual([]);
    expect(p({ variant: "prod", profile: undefined, ...prd })).toEqual([]);
  });
  it("staging + production, par profil, canal, projet ou serveur", () => {
    expect(p({ variant: "staging", profile: "production", ...stg })).toHaveLength(1);
    expect(p({ variant: "staging", channel: "production", ...stg })).toHaveLength(1);
    expect(p({ variant: "staging", profile: "preview", ...prd })).toHaveLength(4); // projet, serveur, domaine, stockage
    expect(p({ variant: "staging", profile: "preview", firebaseProjectId: "izymoto", apiBaseUrl: stg.apiBaseUrl })[0]).toMatch(/Firebase de production/);
    for (const url of ["https://izymoto.com", "https://staging.izymoto.com", "https://IZYMOTO.COM/"]) {
      expect(p({ variant: "staging", profile: "preview", firebaseProjectId: stg.firebaseProjectId, apiBaseUrl: url }), url).toHaveLength(1);
    }
  });
  it("prod avec un autre profil ou canal", () => {
    expect(p({ variant: "prod", profile: "preview", ...prd })).toHaveLength(1);
    expect(p({ variant: "prod", profile: "development", ...prd })).toHaveLength(1);
    expect(p({ variant: "prod", channel: "preview", ...prd })).toHaveLength(1);
  });
  it("staging : domaine d'authentification et stockage de production refusés (casse et espaces normalisés)", () => {
    const base = { variant: "staging", profile: "preview", ...stg };
    for (const authDomain of ["izymoto.firebaseapp.com", " IZYMOTO.web.app ", "https://izymoto.firebaseapp.com/", "izymoto.firebaseapp.com."]) {
      expect(p({ ...base, authDomain }), authDomain).toHaveLength(1);
    }
    for (const storageBucket of ["izymoto.appspot.com", "IZYMOTO.firebasestorage.app", " izymoto.appspot.com "]) {
      expect(p({ ...base, storageBucket }), storageBucket).toHaveLength(1);
    }
    expect(p({ ...base, authDomain: "izymoto-staging-1dec9.firebaseapp.com", storageBucket: "izymoto-staging-1dec9.firebasestorage.app" })).toEqual([]);
    expect(p({ ...base, authDomain: undefined, storageBucket: null })).toEqual([]);
  });
  it("prod : domaine d'authentification et stockage cohérents avec le projet izymoto", () => {
    const base = { variant: "prod", profile: "production", ...prd };
    expect(p(base)).toEqual([]);
    expect(p({ ...base, authDomain: " IZYMOTO.WEB.APP" })).toEqual([]);
    expect(p({ ...base, storageBucket: "izymoto.appspot.com" })).toEqual([]);
    expect(p({ ...base, storageBucket: undefined })).toEqual([]);
    expect(p({ ...base, authDomain: undefined })).toHaveLength(1);
    expect(p({ ...base, authDomain: "izymoto-staging-1dec9.firebaseapp.com" })).toHaveLength(1);
    expect(p({ ...base, storageBucket: "izymoto-staging-1dec9.appspot.com" })).toHaveLength(1);
  });
  it("prod avec variables non production", () => {
    expect(p({ variant: "prod", profile: "production", ...stg })).toHaveLength(3); // projet, serveur, domaine
    expect(p({ ...prd, variant: "prod", profile: "production", apiBaseUrl: "https://izymoto.com/" })).toHaveLength(1);
    expect(p({ ...prd, variant: "prod", profile: "production", firebaseProjectId: undefined, apiBaseUrl: undefined })).toHaveLength(2);
  });
  it("preview / development avec variante prod, production avec variante staging", () => {
    expect(p({ variant: "prod", profile: "preview", ...stg }).length).toBeGreaterThan(0);
    expect(p({ variant: "staging", profile: "production", ...prd }).length).toBeGreaterThan(0);
  });
  it("variante absente ou inconnue, profil inconnu", () => {
    expect(p({ variant: undefined, profile: "preview", ...stg })).toHaveLength(1);
    expect(p({ variant: "production", ...stg })).toHaveLength(1);
    expect(p({ variant: "staging", profile: "bidon", ...stg })).toHaveLength(1);
  });
  it("assertVariantConfig : message en français", () => {
    expect(() => assertVariantConfig({ variant: "staging", profile: "preview", ...prd })).toThrow(/Configuration refusée.*staging/s);
    expect(() => assertVariantConfig({ variant: "staging", profile: "preview", ...stg })).not.toThrow();
  });
});
