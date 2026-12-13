import { describe, expect, it } from "vitest";
import { isValidBookingId, parseDeepLink, pathFromNotificationData } from "../src/deepLinks";

const ID = "AbC123_x-9";

describe("parseDeepLink — liens universels", () => {
  it("ouvre l'accueil pour /chauffeur et les écrans sans équivalent", () => {
    expect(parseDeepLink("https://izymoto.com/chauffeur")).toBe("/");
    expect(parseDeepLink("https://izymoto.com/chauffeur/")).toBe("/");
    expect(parseDeepLink("https://izymoto.com/chauffeur/mes-courses")).toBe("/");
    expect(parseDeepLink("https://izymoto.com/chauffeur/courses")).toBe("/");
    expect(parseDeepLink("https://izymoto.com/chauffeur/connexion")).toBe("/");
  });

  it("ouvre le profil", () => {
    expect(parseDeepLink("https://izymoto.com/chauffeur/profil")).toBe("/profil");
  });

  it("ouvre une course au bookingId valide", () => {
    expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${ID}`)).toBe(`/course/${ID}`);
    expect(parseDeepLink(`https://izymoto.com/chauffeur/mes-courses/${ID}`)).toBe(`/course/${ID}`);
  });

  it("renvoie à l'accueil pour un bookingId invalide", () => {
    for (const bad of ["a%2Fb", "a.b", "a b", "..", "a".repeat(201), "<script>"]) {
      expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${bad}`)).toBe("/");
    }
  });

  it("laisse l'inscription sur le site (accueil)", () => {
    expect(parseDeepLink("https://izymoto.com/chauffeur/inscription")).toBe("/");
    expect(parseDeepLink("https://izymoto.com/chauffeur/inscription/etape-2")).toBe("/");
  });

  it("refuse hôte inconnu, http, faux hôtes et chemins hors /chauffeur", () => {
    expect(parseDeepLink(`https://evil.example/chauffeur/courses/${ID}`)).toBe("/");
    expect(parseDeepLink(`https://izymoto.com.evil.example/chauffeur/courses/${ID}`)).toBe("/");
    expect(parseDeepLink(`https://user@izymoto.com/chauffeur/courses/${ID}`)).toBe("/");
    expect(parseDeepLink(`http://izymoto.com/chauffeur/courses/${ID}`)).toBe("/");
    expect(parseDeepLink(`https://izymoto.com/admin/courses/${ID}`)).toBe("/");
    expect(parseDeepLink(`https://izymoto.com/profil`)).toBe("/");
  });

  it("ignore requête et fragment (aucun jeton lu)", () => {
    expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${ID}?token=abc&action=accept#x`)).toBe(`/course/${ID}`);
    expect(parseDeepLink("https://izymoto.com/chauffeur?next=/profil")).toBe("/");
  });
});

describe("parseDeepLink — schéma de l'appli", () => {
  it("accepte le schéma de la variante staging, même liste blanche", () => {
    expect(parseDeepLink(`izymoto-chauffeur-staging://course/${ID}`)).toBe(`/course/${ID}`);
    expect(parseDeepLink("izymoto-chauffeur-staging://profil")).toBe("/profil");
    expect(parseDeepLink("izymoto-chauffeur-staging://inconnu")).toBe("/");
    expect(parseDeepLink("izymoto-chauffeur-stagingx://profil")).toBe("/");
  });

  it("accepte izymoto-chauffeur://", () => {
    expect(parseDeepLink("izymoto-chauffeur://")).toBe("/");
    expect(parseDeepLink("izymoto-chauffeur:///")).toBe("/");
    expect(parseDeepLink("izymoto-chauffeur://profil")).toBe("/profil");
    expect(parseDeepLink(`izymoto-chauffeur://course/${ID}`)).toBe(`/course/${ID}`);
    expect(parseDeepLink(`izymoto-chauffeur:///course/${ID}`)).toBe(`/course/${ID}`);
    expect(parseDeepLink(`izymoto-chauffeur://chauffeur/courses/${ID}`)).toBe(`/course/${ID}`);
  });

  it("renvoie à l'accueil pour un chemin ou un identifiant invalide", () => {
    expect(parseDeepLink("izymoto-chauffeur://inconnu")).toBe("/");
    expect(parseDeepLink("izymoto-chauffeur://course/%2e%2e")).toBe("/");
    expect(parseDeepLink("izymoto-chauffeur://course/a/b")).toBe("/");
    expect(parseDeepLink("izymoto-chauffeur://course")).toBe("/");
    expect(parseDeepLink("izymoto-chauffeur://paiement/confirmer/abc")).toBe("/");
  });

  it("refuse les autres schémas (dont celui de l'appli Client)", () => {
    expect(parseDeepLink(`izymoto://course/${ID}`)).toBe("/");
    expect(parseDeepLink("javascript://izymoto.com/chauffeur/profil")).toBe("/");
  });
});

describe("parseDeepLink — entrées inattendues", () => {
  it("ne lève jamais d'exception et renvoie l'accueil", () => {
    for (const v of [undefined, null, 42, {}, "", " ", "n'importe quoi", "//izymoto.com/chauffeur/profil", "x".repeat(5000)]) {
      expect(parseDeepLink(v)).toBe("/");
    }
  });

  it("accepte un chemin interne de la liste blanche", () => {
    expect(parseDeepLink("/")).toBe("/");
    expect(parseDeepLink(`/course/${ID}`)).toBe(`/course/${ID}`);
    expect(parseDeepLink("/+not-found")).toBe("/");
  });
});

describe("pathFromNotificationData", () => {
  it("ouvre la course d'une notification « nouvelle course »", () => {
    expect(pathFromNotificationData({ type: "ride_available", bookingId: ID })).toBe(`/course/${ID}`);
  });

  it("valide le bookingId et le type, sinon accueil", () => {
    expect(pathFromNotificationData({ type: "ride_available", bookingId: "../x" })).toBe("/");
    expect(pathFromNotificationData({ type: "ride_available" })).toBe("/");
    expect(pathFromNotificationData({ type: "ride_accepted", bookingId: ID })).toBe("/");
    expect(pathFromNotificationData({ type: "ride_available", bookingId: 12 })).toBe("/");
    expect(pathFromNotificationData(null)).toBe("/");
    expect(pathFromNotificationData("texte")).toBe("/");
  });
});

describe("isValidBookingId", () => {
  it("applique le même format que le serveur", () => {
    expect(isValidBookingId("abc_DEF-123")).toBe(true);
    expect(isValidBookingId("")).toBe(false);
    expect(isValidBookingId("a/b")).toBe(false);
    expect(isValidBookingId(undefined)).toBe(false);
  });
});
