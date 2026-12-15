import { describe, expect, it } from "vitest";
import { resolveAppVariant, variantConfigProblems } from "../config-guard";

const staging = {
  variant: "staging",
  firebaseProjectId: "izymoto-staging-1dec9",
  apiBaseUrl: "https://izymoto-staging.vercel.app",
  authDomain: "izymoto-staging-1dec9.firebaseapp.com",
  storageBucket: "izymoto-staging-1dec9.firebasestorage.app",
};
const prod = {
  variant: "prod",
  firebaseProjectId: "izymoto",
  apiBaseUrl: "https://izymoto.com",
  authDomain: "izymoto.firebaseapp.com",
  storageBucket: "izymoto.firebasestorage.app",
};

describe("garde-fou de variante (appli Client)", () => {
  it("staging et prod cohérents acceptés", () => {
    expect(variantConfigProblems({ ...staging, profile: "preview" })).toEqual([]);
    expect(variantConfigProblems({ ...prod, profile: "production" })).toEqual([]);
  });

  it("staging avec valeurs de production refusé (projet, serveur, domaine, stockage)", () => {
    expect(variantConfigProblems({ ...staging, firebaseProjectId: "izymoto" })).toHaveLength(1);
    expect(variantConfigProblems({ ...staging, apiBaseUrl: "https://www.izymoto.com" })).toHaveLength(1);
    expect(variantConfigProblems({ ...staging, authDomain: "izymoto.web.app" })).toHaveLength(1);
    expect(variantConfigProblems({ ...staging, storageBucket: "izymoto.appspot.com" })).toHaveLength(1);
  });

  it("prod avec valeurs de staging refusé", () => {
    expect(variantConfigProblems({ ...prod, firebaseProjectId: "izymoto-staging-1dec9" }).length).toBeGreaterThan(0);
    expect(variantConfigProblems({ ...prod, apiBaseUrl: "https://izymoto-staging.vercel.app" }).length).toBeGreaterThan(0);
    expect(variantConfigProblems({ ...prod, authDomain: staging.authDomain }).length).toBeGreaterThan(0);
  });

  it("variante et profil croisés refusés (profil, canal)", () => {
    expect(variantConfigProblems({ ...staging, profile: "production" })).toHaveLength(1);
    expect(variantConfigProblems({ ...prod, profile: "preview" })).toHaveLength(1);
    expect(variantConfigProblems({ ...prod, channel: "development" })).toHaveLength(1);
    expect(variantConfigProblems({ ...staging, channel: "production" })).toHaveLength(1);
  });

  it("variante absente ou inconnue refusée", () => {
    expect(variantConfigProblems({ ...staging, variant: undefined })).toHaveLength(1);
    expect(variantConfigProblems({ ...staging, variant: "beta" })).toHaveLength(1);
  });

  it("URL illisible en staging = refus", () => {
    for (const url of ["https://izymoto.com:99999", "http:izymoto.com", "https:/izymoto.com", "https://:::"]) {
      expect(variantConfigProblems({ ...staging, apiBaseUrl: url }), url).toHaveLength(1);
    }
  });

  it("APP_VARIANT : obligatoire en EAS, staging par défaut en local, valeur invalide refusée", () => {
    expect(() => resolveAppVariant({ variant: "", profile: "preview" })).toThrow(/obligatoire/);
    expect(resolveAppVariant({ variant: undefined, profile: undefined })).toBe("staging");
    expect(resolveAppVariant({ variant: " PROD ", profile: "production" })).toBe("prod");
    expect(() => resolveAppVariant({ variant: "demo" })).toThrow(/invalide/);
  });
});
