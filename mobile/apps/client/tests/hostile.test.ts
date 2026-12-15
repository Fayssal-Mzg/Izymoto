// QA M4b1 : cas hostiles sur les fonctions pures de l'appli Client.
import { describe, expect, it } from "vitest";
import { normalizePhone as normalizeFrenchPhone, formatPhone as formatFrenchPhone } from "../src/phone";
import { joinName, resolveClientGate, splitName, validateNamePart, buildNewProfile, buildProfileUpdate } from "../src/profile";
import { siteUrl } from "../src/links";
import { parseClientDeepLink } from "../src/deepLinks";

describe("téléphone hostile", () => {
  it("rejette les formats piégés", () => {
    const bad = [
      "",
      "06",
      "0812345678", // numéro spécial
      "+33 8 12 34 56 78",
      "+330612345678 ", // OK après trim : vérifié ci-dessous
      "+33 0 0 6 12 34 56 78",
      "+3306123456789",
      "06123456789",
      "+44 7911", // international trop court
      "+1234567890123456", // 16 chiffres
      "0612345678\n0712345678",
      "06 12 34 56 78; DROP",
      "+33٦١٢٣٤٥٦٧٨", // chiffres arabes-indiques
      "０６１２３４５６７８", // pleine largeur
      "06１２345678",
      "+33 6 12 34 56 7a",
      "tel:+33612345678",
      "+33-+6-12-34-56-78",
      "+33(0)(6)12345678x",
    ];
    for (const s of bad) {
      if (s === "+330612345678 ") continue;
      expect(normalizeFrenchPhone(s), JSON.stringify(s)).toBeNull();
    }
  });
  it("accepte +33 0 6… (0 facultatif) mais pas 00 33 0 6 au-delà", () => {
    expect(normalizeFrenchPhone("+330612345678")).toBe("+33612345678");
  });
  it("types non chaîne et longueur excessive", () => {
    for (const v of [null, undefined, 612345678, {}, [], ["0612345678"], true]) expect(normalizeFrenchPhone(v)).toBeNull();
    expect(normalizeFrenchPhone("0" + "6".repeat(50))).toBeNull();
    expect(normalizeFrenchPhone(" ".repeat(41) + "0612345678")).toBeNull();
  });
  it("espaces insécables et fines (NBSP, U+202F, U+2009) : comportement", () => {
    // \s de JS couvre NBSP, U+202F, U+2009 : un numéro copié depuis un SMS / contact doit passer.
    expect(normalizeFrenchPhone("06\u00A012\u00A034\u00A056\u00A078")).toBe("+33612345678");
    expect(normalizeFrenchPhone("+33\u202F6\u202F12\u202F34\u202F56\u202F78")).toBe("+33612345678");
    expect(normalizeFrenchPhone("06\u200B12345678")).toBeNull(); // espace de largeur nulle : refusé
    expect(normalizeFrenchPhone("06\u202E12345678")).toBeNull(); // contrôle bidi : refusé
  });
  it("sortie toujours E.164 strict ; formatage lisible ou inchangé", () => {
    const out = normalizeFrenchPhone("(06) 12-34.56 78");
    expect(out).toMatch(/^\+33[67]\d{8}$/);
    expect(formatFrenchPhone("+33612345678")).toBe("+33 6 12 34 56 78");
    expect(formatFrenchPhone("+3361234")).toBe("+3361234");
    expect(formatFrenchPhone("<script>")).toBe("<script>");
  });
});

describe("noms hostiles", () => {
  it("longueurs", () => {
    expect(validateNamePart("a")).toBe("a");
    expect(validateNamePart("a".repeat(50))).toBe("a".repeat(50));
    expect(validateNamePart("a".repeat(51))).toBeNull();
    expect(validateNamePart("")).toBeNull();
    expect(validateNamePart("   ")).toBeNull();
  });
  it("caractères de contrôle, balises, chiffres, emoji refusés", () => {
    for (const s of ["Ada\u0000", "Ada\u0007x", "Ada\u202Eevil", "Ada\u200Bx", "<b>Ada</b>", "Ada1", "Ada😀", "-Ada", "'Ada", ".Ada", "Ada;x", "Ada\u0085x"]) {
      expect(validateNamePart(s), JSON.stringify(s)).toBeNull();
    }
  });
  it("noms légitimes", () => {
    expect(validateNamePart("Jean-Pierre")).toBe("Jean-Pierre");
    expect(validateNamePart("O'Brien")).toBe("O'Brien");
    expect(validateNamePart("  Élodie   Marie ")).toBe("Élodie Marie");
    expect(validateNamePart("Nguyễn")).toBe("Nguyễn");
    expect(validateNamePart("Zoë")).toBe("Zoë");
    expect(validateNamePart("张伟")).toBe("张伟");
  });
  it("types non chaîne", () => {
    for (const v of [null, undefined, 1, {}, ["a"]]) expect(validateNamePart(v)).toBeNull();
  });
  it("tabulations et sauts de ligne internes sont réduits à un espace", () => {
    expect(validateNamePart("Ada\tLove\nlace")).toBe("Ada Love lace");
  });
  it("joinName : nom complet ≤ 101 caractères, jamais d'élément vide", () => {
    expect(joinName("Ada", "")).toBeNull();
    expect(joinName("", "L")).toBeNull();
    expect(joinName("Ada", "Love\u0000")).toBeNull();
    expect(joinName("Ada", "Lovelace")).toBe("Ada Lovelace");
  });
  it("splitName : entrée null, espaces insécables", () => {
    expect(splitName(null)).toEqual({ firstName: "", lastName: "" });
    expect(splitName("  Ada \u00A0 Love  lace ")).toEqual({ firstName: "Ada", lastName: "Love lace" });
  });
});

describe("garde-fou D-003 hostile", () => {
  const nc = (r: unknown) => expect(r).toMatchObject({ kind: "not-client" });
  it("rôle inconnu / casse / espaces / types : refusé", () => {
    for (const role of ["admin", "Driver", "DRIVER", " client", "client ", "Client", "superuser", 1, true, {}, [], ["client"], ""]) {
      nc(resolveClientGate({ role, displayName: "Ada L", phoneNumber: "+33612345678" }));
    }
  });
  it("isAdmin true => admin, même avec role client", () => {
    expect(resolveClientGate({ isAdmin: true, role: "client", displayName: "A B", phoneNumber: "+33612345678" })).toEqual({ kind: "not-client", reason: "admin" });
  });
  it("isAdmin chaîne/nombre/tout sauf false/null/absent : refusé (durcissement)", () => {
    for (const v of ["true", "TRUE", 1, "1", "yes", 0, "", "false", {}, []]) {
      nc(resolveClientGate({ isAdmin: v, role: "client", displayName: "Ada L", phoneNumber: "+33612345678" }));
    }
  });
  it("role null / absent = client (comme les règles)", () => {
    expect(resolveClientGate({ displayName: "Ada L", phoneNumber: "+33612345678" }).kind).toBe("active");
    expect(resolveClientGate({ role: null, displayName: "Ada L", phoneNumber: "+33612345678" }).kind).toBe("active");
  });
  it("isAdmin false / null / undefined : client", () => {
    for (const v of [false, null, undefined]) {
      expect(resolveClientGate({ isAdmin: v, role: "client", displayName: "Ada L", phoneNumber: "+33612345678" }).kind).toBe("active");
    }
  });
  it("profil partiel : manque nom ou téléphone => needs-profile", () => {
    expect(resolveClientGate({ role: "client" })).toMatchObject({ kind: "needs-profile", exists: true });
    expect(resolveClientGate({ role: "client", displayName: "Ada" })).toMatchObject({ kind: "needs-profile" });
    expect(resolveClientGate({ role: "client", phoneNumber: "+33612345678" })).toMatchObject({ kind: "needs-profile" });
    expect(resolveClientGate({ role: "client", displayName: "   ", phoneNumber: "+33612345678" })).toMatchObject({ kind: "needs-profile" });
    expect(resolveClientGate({ role: "client", displayName: "Ada", phoneNumber: "12" })).toMatchObject({ kind: "needs-profile" });
    expect(resolveClientGate({ role: "client", displayName: 42, phoneNumber: 612345678 })).toMatchObject({ kind: "needs-profile", displayName: "", phoneNumber: "" });
  });
  it("document absent / null / vide", () => {
    expect(resolveClientGate(undefined)).toMatchObject({ kind: "needs-profile", exists: false });
    expect(resolveClientGate(null)).toMatchObject({ kind: "needs-profile", exists: false });
    expect(resolveClientGate({})).toMatchObject({ kind: "needs-profile", exists: true });
  });
  it("prototype pollué ou clés inattendues sans effet", () => {
    nc(resolveClientGate({ role: "client", __proto__: { isAdmin: true } } as never, { status: "active" }));
    expect(resolveClientGate({ role: "driver", displayName: "Ada L", phoneNumber: "+33612345678" }, { status: "rejected" }).kind).toBe("active");
    expect(resolveClientGate({ role: "client", driverStatus: "approved", displayName: "Ada L", phoneNumber: "+33612345678" }).kind).toBe("active");
  });
  it("buildNewProfile ignore toute tentative d'élévation et ne contient que des clés autorisées", () => {
    const p = buildNewProfile({ uid: "u", email: null, displayName: "A B", photoURL: null, phoneNumber: "+33612345678", isAdmin: true, role: "admin" } as never, 1);
    expect(p.isAdmin).toBe(false);
    expect(p.role).toBe("client");
    const u = buildProfileUpdate({ phoneNumber: "+33612345678", role: "driver", isAdmin: true } as never, 1);
    expect(Object.keys(u).sort()).toEqual(["phoneNumber", "updatedAt"]);
  });
});

describe("siteUrl hostile", () => {
  it("refuse tout ce qui n'est pas https simple", () => {
    for (const b of [undefined, "", "http://izymoto.com", "javascript:alert(1)", "https://", "https://evil.com/path", "https://izymoto.com@evil.com", "https://izymoto.com:99999999", "https://a b.com", "https://izymoto.com?x=1", "//izymoto.com", "https://izymoto.com\\@evil.com", "https://[::1]"]) {
      expect(siteUrl(b, "/reserver"), String(b)).toBeNull();
    }
  });
  it("accepte https avec port et slash final", () => {
    expect(siteUrl("https://izymoto.com/", "/reserver")).toBe("https://izymoto.com/reserver");
    expect(siteUrl(" https://staging.izymoto.com:8443// ", "/politique-de-confidentialite")).toBe("https://staging.izymoto.com:8443/politique-de-confidentialite");
  });
});

describe("liens profonds hostiles", () => {
  const home = "/";
  it("encodages, doubles schémas, traversées -> accueil", () => {
    const hostile = [
      "izymoto-client://%61ide", // encodage : pas décodé
      "izymoto-client://aide%2F..%2Fcompte",
      "izymoto-client://aide%00",
      "izymoto-client://izymoto-client://aide",
      "izymoto-client:aide",
      "izymoto-client://compte/aide",
      "izymoto-client://aide/compte",
      "izymoto-client://aide\\compte",
      "izymoto-client://aide;x",
      "izymoto-client://aide@evil.com",
      "izymoto-client://evil.com@aide",
      "izymoto-client://aide:80",
      "javascript:alert(1)",
      "izymoto-client+evil://aide",
      "izymoto-clientx://aide",
      "https://izymoto-client://aide",
      "//evil.com/aide",
      "///aide",
      "/aide/../compte",
      "/%2e%2e/compte",
      "/aide%2Fx",
      "/aide\n/compte",
      "izymoto-client://aide\ncompte",
      "izymoto-client://" + "a".repeat(3000),
      "",
      "izymoto-client://\u0430ide", // cyrillique
    ];
    for (const u of hostile) expect(parseClientDeepLink(u), JSON.stringify(u.slice(0, 60))).toBe(home);
  });
  it("types non chaîne", () => {
    for (const v of [null, undefined, 1, {}, ["izymoto-client://aide"]]) expect(parseClientDeepLink(v)).toBe(home);
  });
  it("espaces autour tolérés, casse du schéma tolérée", () => {
    expect(parseClientDeepLink("  izymoto-client://compte  ")).toBe("/compte");
    expect(parseClientDeepLink("Izymoto-Client-Staging://AIDE")).toBe(home); // chemins sensibles à la casse
  });
  it("chemin et requête/fragment combinés restent sans effet", () => {
    expect(parseClientDeepLink("izymoto-client://compte?x=izymoto-client://aide#/aide")).toBe("/compte");
    expect(parseClientDeepLink("izymoto-client://?/compte")).toBe(home);
    expect(parseClientDeepLink("izymoto-client://#compte")).toBe(home);
  });
});

describe("variantes tolérées (documentées)", () => {
  it("0033 0 6… et izymoto-client:///aide sont acceptés, sans risque", () => {
    expect(normalizeFrenchPhone("00330612345678")).toBe("+33612345678");
    expect(parseClientDeepLink("izymoto-client:///aide")).toBe("/aide");
  });
});
