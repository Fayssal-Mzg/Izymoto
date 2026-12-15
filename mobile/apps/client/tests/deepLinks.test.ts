import { describe, expect, it } from "vitest";
import { parseClientDeepLink } from "../src/deepLinks";

describe("liens profonds de l'appli Client", () => {
  it("liste blanche : compte et aide, schémas prod et staging", () => {
    expect(parseClientDeepLink("izymoto-client://aide")).toBe("/aide");
    expect(parseClientDeepLink("izymoto-client-staging://compte")).toBe("/compte");
    expect(parseClientDeepLink("IZYMOTO-CLIENT://aide/")).toBe("/aide");
    expect(parseClientDeepLink("/aide")).toBe("/aide");
    expect(parseClientDeepLink("/compte")).toBe("/compte");
  });

  it("accueil pour l'accueil et les chemins inconnus", () => {
    for (const url of ["izymoto-client://", "izymoto-client://inconnu", "/", "/inconnu", "izymoto-client://aide/autre", "izymoto-client://aide/../compte"]) {
      expect(parseClientDeepLink(url), url).toBe("/");
    }
  });

  it("la requête et le fragment ne sont jamais lus (aucun jeton ne transite)", () => {
    expect(parseClientDeepLink("izymoto-client://aide?token=abc&next=/compte")).toBe("/aide");
    expect(parseClientDeepLink("izymoto-client://?next=compte")).toBe("/");
    expect(parseClientDeepLink("izymoto-client://compte#idToken=xyz")).toBe("/compte");
    expect(parseClientDeepLink("/aide?token=abc")).toBe("/aide");
  });

  it("liens hostiles -> accueil", () => {
    const hostile = [
      "https://izymoto.com/aide",
      "https://izymoto.com/chauffeur/profil",
      "https://evil.test/aide",
      "http://izymoto.com/compte",
      "izymoto-chauffeur://aide",
      "javascript:alert(1)",
      "file:///secret",
      "//evil.test/aide",
      "izymoto-client://evil@aide",
      "izymoto-client://aide%2F..%2Fcompte",
      "izymoto-client://compte/%2e%2e",
      "izymoto-client://__proto__",
      "izymoto-client://constructor",
      "izymoto-client://toString",
      "/__proto__",
      "izymoto-client://" + "a".repeat(3000),
      "izymoto-client://a/b/c/d/e",
      "izymoto-client:aide",
      "aide",
      "",
    ];
    for (const url of hostile) expect(parseClientDeepLink(url), url).toBe("/");
  });

  it("valeurs non textuelles -> accueil", () => {
    for (const value of [null, undefined, 42, {}, ["izymoto-client://aide"]]) expect(parseClientDeepLink(value)).toBe("/");
  });
});
