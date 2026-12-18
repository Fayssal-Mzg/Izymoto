import { describe, expect, it } from "vitest";
import { coursePath, isValidBookingId, parseDeepLink } from "../src/deepLinks";

const ID = "AbC123_x-9";

describe("parseDeepLink — /chauffeur/inscription et variantes (jamais ouvert dans l'appli)", () => {
  const variants = [
    "https://izymoto.com/chauffeur/inscription",
    "https://izymoto.com/chauffeur/inscription/",
    "https://izymoto.com/chauffeur/inscription/etape-2",
    "https://izymoto.com/chauffeur/inscription?x=1",
    "https://izymoto.com/chauffeur/inscription#frag",
    "https://izymoto.com/chauffeur/INSCRIPTION",
    "https://izymoto.com/chauffeur/Inscription/",
    "https://izymoto.com/CHAUFFEUR/inscription",
    "https://izymoto.com/chauffeur%2Finscription",
    "https://izymoto.com/chauffeur/%69nscription",
    "https://izymoto.com/chauffeur/inscription%2F",
    "https://izymoto.com/chauffeur/./inscription",
    "https://izymoto.com/chauffeur/../chauffeur/inscription",
    "https://izymoto.com/chauffeur//inscription",
    "https://izymoto.com//chauffeur/inscription",
    "https://izymoto.com/chauffeur/courses/../inscription",
    "https://izymoto.com/chauffeur/inscription.html",
    "https://izymoto.com/chauffeur/inscription;a=b",
    "izymoto-chauffeur://inscription",
    "izymoto-chauffeur://chauffeur/inscription",
    "izymoto-chauffeur://chauffeur/inscription/",
    "izymoto-chauffeur:///chauffeur/inscription",
    "izymoto-chauffeur://chauffeur/INSCRIPTION",
    "/chauffeur/inscription",
    "/chauffeur/inscription/",
    "/chauffeur/INSCRIPTION",
  ];
  for (const url of variants) {
    it(`${url} -> accueil`, () => {
      expect(parseDeepLink(url)).toBe("/");
    });
  }
});

describe("parseDeepLink — traversée et encodages", () => {
  it("n'interprète jamais « .. », « . » ni les séquences encodées", () => {
    for (const p of ["..", ".", "%2e%2e", "%2E%2E", "..%2f", "%2e%2e%2f", "%252e%252e", "a%00b", "a%0Ab", "a%5Cb", "a\\b"]) {
      expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${p}`)).toBe("/");
      expect(parseDeepLink(`izymoto-chauffeur://course/${p}`)).toBe("/");
    }
    expect(parseDeepLink("https://izymoto.com/chauffeur/courses/../profil")).toBe("/");
    expect(parseDeepLink("https://izymoto.com/chauffeur/%2e%2e/admin")).toBe("/");
    expect(parseDeepLink("https://izymoto.com/chauffeur/profil/..")).toBe("/");
  });

  it("espaces, retours à la ligne et caractères de contrôle autour de l'URL", () => {
    expect(parseDeepLink(`  https://izymoto.com/chauffeur/profil  `)).toBe("/profil");
    expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${ID}\n`)).toBe(`/course/${ID}`);
    expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${ID}\n/../x`)).toBe("/");
    expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/a\tb`)).toBe("/");
  });

  it("chemin trop profond", () => {
    expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${ID}/x/y/z`)).toBe("/");
    expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${ID}/extra`)).toBe("/");
  });
});

describe("parseDeepLink — bookingId invalides", () => {
  const bad = [
    "",
    "a".repeat(201),
    "../x",
    "..%2Fx",
    "a/b",
    "a%2Fb",
    "a%2fb",
    "a b",
    "a+b",
    "a.b",
    "a:b",
    "a@b",
    "a;b",
    "a'b",
    "a\"b",
    "<script>alert(1)</script>",
    "%3Cscript%3E",
    "é",
    "%C3%A9",
    "a%00",
    "${x}",
    "{{x}}",
    "a$b",
    "a*b",
    "a(b)",
    "a[b]",
    "😀",
  ];
  for (const b of bad) {
    it(`bookingId « ${b.slice(0, 30)} » refusé`, () => {
      expect(isValidBookingId(b)).toBe(false);
      expect(coursePath(b)).toBe("/");
      expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${b}`)).toBe("/");
      expect(parseDeepLink(`https://izymoto.com/chauffeur/mes-courses/${b}`)).toBe("/");
      expect(parseDeepLink(`izymoto-chauffeur://course/${b}`)).toBe("/");
      expect(parseDeepLink(`/course/${b}`)).toBe("/");
    });
  }

  it("non-chaînes refusées", () => {
    for (const v of [null, undefined, 1, {}, [], ["a"], true]) expect(isValidBookingId(v)).toBe(false);
  });

  it("limites de longueur : 200 accepté, 201 refusé", () => {
    expect(isValidBookingId("a".repeat(200))).toBe(true);
    expect(isValidBookingId("a".repeat(201))).toBe(false);
  });

  it("un « bookingId » vide (barre finale) mène à l'accueil", () => {
    expect(parseDeepLink("https://izymoto.com/chauffeur/courses/")).toBe("/");
    expect(parseDeepLink("izymoto-chauffeur://course/")).toBe("/");
  });
});

describe("parseDeepLink — schémas étrangers", () => {
  const others = [
    `izymoto://course/${ID}`,
    `izymoto-client://course/${ID}`,
    `izymoto-chauffeur2://course/${ID}`,
    `xizymoto-chauffeur://course/${ID}`,
    `javascript:alert(1)`,
    `javascript://izymoto.com/chauffeur/profil`,
    `data:text/html,<script>alert(1)</script>`,
    `file:///etc/passwd`,
    `ftp://izymoto.com/chauffeur/profil`,
    `intent://izymoto.com/chauffeur/profil#Intent;scheme=https;end`,
    `http://izymoto.com/chauffeur/profil`,
    `HTTP://izymoto.com/chauffeur/profil`,
    `wss://izymoto.com/chauffeur/profil`,
    `//izymoto.com/chauffeur/profil`,
    `exp://izymoto.com/chauffeur/profil`,
  ];
  for (const u of others) {
    it(`${u.slice(0, 50)} -> accueil`, () => expect(parseDeepLink(u)).toBe("/"));
  }

  it("le schéma de l'appli est insensible à la casse mais reste limité à la liste blanche", () => {
    expect(parseDeepLink(`IZYMOTO-CHAUFFEUR://course/${ID}`)).toBe(`/course/${ID}`);
    expect(parseDeepLink("IZYMOTO-CHAUFFEUR://paiement/x")).toBe("/");
  });
});

describe("parseDeepLink — hôtes", () => {
  const hosts = [
    "izymoto.com.evil.com",
    "evil.com",
    "izymoto.co",
    "izymoto.com.",
    "izymoto.com:8443",
    "izymoto.com:443",
    "user@izymoto.com",
    "user:pw@izymoto.com",
    "izymoto.com@evil.com",
    "evil.com@izymoto.com",
    "evil.com%2F@izymoto.com",
    "evil.com#@izymoto.com",
    "evil.com\\@izymoto.com",
    "evilizymoto.com",
    "sub.izymoto.com",
    "staging.izymoto.com",
    "xn--izymoto-9ya.com",
    "izymoto.com%2eevil.com",
    "izymoto%2ecom",
    "",
    "127.0.0.1",
    "localhost",
  ];
  for (const h of hosts) {
    it(`hôte « ${h} » refusé`, () => {
      expect(parseDeepLink(`https://${h}/chauffeur/courses/${ID}`)).toBe("/");
      expect(parseDeepLink(`https://${h}/chauffeur/profil`)).toBe("/");
    });
  }

  it("evil.com/chauffeur et évasions par chemin", () => {
    expect(parseDeepLink("https://evil.com/chauffeur")).toBe("/");
    expect(parseDeepLink("https://evil.com/chauffeur/profil")).toBe("/");
    expect(parseDeepLink("https://evil.com/?u=https://izymoto.com/chauffeur/profil")).toBe("/");
    expect(parseDeepLink("https://evil.com#https://izymoto.com/chauffeur/profil")).toBe("/");
  });

  it("hôte exact insensible à la casse", () => {
    expect(parseDeepLink("https://IZYMOTO.com/chauffeur/profil")).toBe("/profil");
  });

  // Cadrage : universal links `https://izymoto.com/chauffeur/…` ; app.config.ts n'associe que izymoto.com.
  it("www.izymoto.com n'est pas ouvert dans l'appli (aligné sur app.config.ts : applinks:izymoto.com)", () => {
    expect(parseDeepLink("https://www.izymoto.com/chauffeur/profil")).toBe("/");
    expect(parseDeepLink(`https://www.izymoto.com/chauffeur/courses/${ID}`)).toBe("/");
  });
});

describe("parseDeepLink — chemins hors espace chauffeur et aucune action", () => {
  it("n'ouvre que profil et course ; rien qui ressemble à une action", () => {
    for (const p of ["accepter", "payer", "supprimer", "logout", "delete", "capture", "paiement/confirmer/abc", "entreprise/invitation/abc"]) {
      expect(parseDeepLink(`https://izymoto.com/chauffeur/${p}`)).toBe("/");
      expect(parseDeepLink(`izymoto-chauffeur://${p}`)).toBe("/");
      expect(parseDeepLink(`https://izymoto.com/chauffeur/courses/${ID}/${p}`)).toBe("/");
    }
  });

  it("la sortie est toujours dans la liste blanche", () => {
    const allowed = /^(\/|\/profil|\/course\/[A-Za-z0-9_-]{1,200})$/;
    const samples = [
      "https://izymoto.com/chauffeur/profil?next=https://evil.com",
      `izymoto-chauffeur://course/${ID}?redirect=//evil.com`,
      "izymoto-chauffeur://profil#token=abc",
      "https://izymoto.com/chauffeur/courses/x%0d%0aSet-Cookie:a=b",
    ];
    for (const s of samples) expect(parseDeepLink(s)).toMatch(allowed);
  });
});
