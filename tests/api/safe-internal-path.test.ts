import { describe, expect, it } from "vitest";
import { safeInternalPath } from "@/lib/auth/safeInternalPath";

const ORIGIN = "https://izymoto.com";

describe("safeInternalPath", () => {
  it.each([
    "/profil/entreprise",
    "/paiement/confirmer/abc?x=1#y",
    "/portefeuille#paliers",
    "/",
  ])("accepte %s", (v) => {
    expect(safeInternalPath(v, ORIGIN)).toBe(v);
  });

  it.each([
    ["//evil.com"],
    ["/\\evil.com"],
    ["\\\\evil.com"],
    ["/%5Cevil.com"],
    ["/%5cevil.com"],
    ["/%2F%2Fevil.com"],
    ["https://evil.com"],
    ["javascript:alert(1)"],
    [""],
    [" /x"],
    ["/x\n"],
    ["/\tevil.com"],
    ["/%0Aevil"],
    ["evil.com"],
  ])("refuse %j", (v) => {
    expect(safeInternalPath(v, ORIGIN)).toBeNull();
  });

  // Refusés uniquement grâce à la vérification après décodage/normalisation.
  it.each([
    ["/..//evil.com"],
    ["/.//evil.com"],
    ["/%2e%2e//evil.com"],
    ["/a/../..//evil.com"],
  ])("refuse la normalisation vers // : %j", (v) => {
    expect(safeInternalPath(v, ORIGIN)).toBeNull();
  });

  it("accepte un double encodage, renvoyé encodé (chemin interne)", () => {
    expect(safeInternalPath("/%252Fevil.com", ORIGIN)).toBe("/%252Fevil.com");
  });

  it("garde le slash pleine chasse comme chemin interne encodé", () => {
    const r = safeInternalPath("/／evil.com", ORIGIN);
    expect(r).toBe("/%EF%BC%8Fevil.com");
    expect(new URL(r as string, ORIGIN).origin).toBe(ORIGIN);
  });

  it("refuse les valeurs non texte", () => {
    expect(safeInternalPath(null, ORIGIN)).toBeNull();
    expect(safeInternalPath(undefined, ORIGIN)).toBeNull();
    expect(safeInternalPath(42, ORIGIN)).toBeNull();
  });
});
