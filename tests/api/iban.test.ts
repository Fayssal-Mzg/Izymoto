// Lot « IBAN journalisé » : validation pure (lib/drivers/iban.ts), sans émulateur.
import { describe, expect, it } from "vitest";
import { lastFour, maskIban, normalizeBic, normalizeHolder, validateIban } from "@/lib/drivers/iban";
import { readFileSync } from "node:fs";
import path from "node:path";

// Version mobile lue en texte (le paquet mobile a sa propre configuration TypeScript) : les deux copies doivent rester identiques.
const mobileSource = readFileSync(path.resolve(__dirname, "../../mobile/packages/shared/src/earnings.ts"), "utf8").replace(/\r\n/g, "\n");
const mobileBody = /export function maskIban\(value: unknown\): string \| null \{([\s\S]*?)\n\}\n/.exec(mobileSource)![1];
const mobileMaskIban = new Function("value", mobileBody) as (v: unknown) => string | null;

const FR = "FR7630006000011234567890189";

describe("validateIban", () => {
  it.each([
    ["FR", FR],
    ["DE", "DE89370400440532013000"],
    ["MC", "MC5811222000010123456789030"],
    ["GB", "GB82WEST12345698765432"],
    ["CH", "CH9300762011623852957"],
  ])("accepte un IBAN %s", (country, iban) => {
    expect(validateIban(iban)).toEqual({ ok: true, iban, country });
  });

  it("retire les espaces et passe en majuscules", () => {
    expect(validateIban(" fr76 3000 6000 0112 3456 7890 189 ")).toEqual({ ok: true, iban: FR, country: "FR" });
  });

  it("refuse une clé fausse", () => {
    expect(validateIban("FR7630006000011234567890188")).toEqual({ ok: false, code: "INVALID_IBAN" });
  });
  it("refuse une longueur incorrecte pour le pays", () => {
    expect(validateIban(FR + "0")).toEqual({ ok: false, code: "INVALID_IBAN" });
    expect(validateIban(FR.slice(0, -1))).toEqual({ ok: false, code: "INVALID_IBAN" });
  });
  it("refuse hors zone SEPA", () => {
    expect(validateIban("BR1800360305000010009795493C1")).toEqual({ ok: false, code: "IBAN_COUNTRY_NOT_ALLOWED" });
  });
  it("refuse Unicode, pleine chasse et non ASCII", () => {
    expect(validateIban("ＦＲ7630006000011234567890189").ok).toBe(false);
    expect(validateIban("FR76３0006000011234567890189").ok).toBe(false);
    expect(validateIban("FR76é0006000011234567890189").ok).toBe(false);
  });
  it("refuse plus de 34 caractères et plus de 200 caractères", () => {
    expect(validateIban("FR76" + "0".repeat(40)).ok).toBe(false);
    expect(validateIban(FR + " ".repeat(200)).ok).toBe(false);
  });
  it("refuse les clés 00, 01 et 99", () => {
    for (const key of ["00", "01", "99"]) expect(validateIban(`FR${key}30006000011234567890189`).ok).toBe(false);
  });
  it("refuse les valeurs non texte", () => {
    for (const v of [undefined, null, 12, {}, [], true, ""]) expect(validateIban(v)).toEqual({ ok: false, code: "INVALID_IBAN" });
  });
});

describe("normalizeBic", () => {
  it("accepte 8 et 11 caractères, vide ou absent", () => {
    expect(normalizeBic("agrifrpp")).toBe("AGRIFRPP");
    expect(normalizeBic("AGRIFRPP882")).toBe("AGRIFRPP882");
    expect(normalizeBic("")).toBe("");
    expect(normalizeBic(undefined)).toBe("");
  });
  it("refuse une valeur invalide", () => {
    for (const v of ["AGRIFR", "AGRIFRPP88", "1234FRPP", "AGRI-RPP", 12, {}]) expect(normalizeBic(v)).toBeNull();
  });
});

describe("normalizeHolder", () => {
  it("accepte un nom courant, accentué ou avec ponctuation", () => {
    expect(normalizeHolder("  Jean-Éric  d'Aubigné ")).toBe("Jean-Éric d'Aubigné");
    expect(normalizeHolder("SARL Moto & Co (Paris)")).toBe("SARL Moto & Co (Paris)");
  });
  it("refuse vide, 1 caractère, 71 caractères, contrôle, balise", () => {
    for (const v of ["", " ", "A", "A".repeat(71), "Jean\u0000", "Jean\nDupont", "<script>alert(1)</script>", "Jean >", 5, null]) {
      expect(normalizeHolder(v)).toBeNull();
    }
    expect(normalizeHolder("A".repeat(70))).not.toBeNull();
  });
});

describe("maskIban", () => {
  it("masque comme la version mobile (échantillons)", () => {
    for (const v of [FR, "DE89 3704 0044 0532 0130 00", "NO9386011117947", "short", "", null, undefined, "é".repeat(20), "A".repeat(35), FR.toLowerCase()]) {
      expect(maskIban(v)).toBe(mobileMaskIban(v));
    }
    expect(maskIban(FR)).toBe("FR76 •••• 0189");
  });
  it("lastFour ne garde que 4 caractères", () => {
    expect(lastFour(FR)).toBe("•••• 0189");
  });
});

describe("QA : normalisation, longueur par pays, titulaire Unicode", () => {
  it("minuscules + espaces ASCII normalisés ; espaces insécables acceptés ; tabulation, saut de ligne et autres espaces Unicode refusés", () => {
    expect(validateIban("fr76 3000 6000 0112 3456 7890 189")).toEqual({ ok: true, iban: FR, country: "FR" });
    for (const sep of ["\u00A0", "\u202F", "\u2009"]) {
      expect(validateIban(`FR76${sep}3000600001123456789${sep}0189`)).toEqual({ ok: true, iban: FR, country: "FR" });
    }
    for (const sep of ["\t", "\n", "\u200B", "\u3000"]) {
      expect(validateIban(`FR76${sep}3000600001123456789${sep}0189`)).toEqual({ ok: false, code: "INVALID_IBAN" });
    }
  });

  it("caractères dont la mise en majuscules donne de l'ASCII (ß, ı, ſ, ﬁ) refusés, IBAN et BIC", () => {
    for (const c of ["ß", "ı", "ſ", "ﬁ"]) {
      expect(validateIban(`FR76${c}0006000011234567890189`).ok).toBe(false);
      expect(validateIban(`${c}R7630006000011234567890189`).ok).toBe(false);
      expect(normalizeBic(`AGRI${c}RPP`)).toBeNull();
    }
    expect(normalizeBic("AGRI\u00A0FRPP")).toBe("AGRIFRPP");
  });

  it("pays SEPA avec une longueur fausse (±1) : INVALID_IBAN, pas COUNTRY_NOT_ALLOWED", () => {
    const base: Record<string, string> = {
      FR, DE: "DE89370400440532013000", GB: "GB82WEST12345698765432", CH: "CH9300762011623852957",
      MC: "MC5811222000010123456789030", NO: "NO9386011117947",
    };
    for (const [country, iban] of Object.entries(base)) {
      expect(validateIban(iban).ok).toBe(true);
      expect(validateIban(iban.slice(0, -1))).toEqual({ ok: false, code: "INVALID_IBAN" });
      expect(validateIban(`${iban}0`)).toEqual({ ok: false, code: "INVALID_IBAN" });
      expect(country.length).toBe(2);
    }
  });

  it("pays hors liste avec une longueur plausible : COUNTRY_NOT_ALLOWED ; pays minuscule normalisé avant", () => {
    expect(validateIban("BR1800360305000010009795493C1")).toEqual({ ok: false, code: "IBAN_COUNTRY_NOT_ALLOWED" });
    expect(validateIban("us12345678901234567")).toEqual({ ok: false, code: "IBAN_COUNTRY_NOT_ALLOWED" });
  });

  it("titulaire : lettres accentuées, arabe, chinois acceptés ; emoji, contrôles bidi (RTL override/isolate), ZWJ/ZWSP, séparateurs de ligne refusés", () => {
    expect(normalizeHolder("Éloïse O’Brien-Müller")).toBe("Éloïse O’Brien-Müller");
    expect(normalizeHolder("محمد علي")).toBe("محمد علي");
    expect(normalizeHolder("王小明")).toBe("王小明");
    for (const bad of [
      "Jean 😀 Dupont", "👨‍👩‍👧", "Jean\u202EtnopuD", "\u202Etnopud naeJ", "Jean\u2067Dupont\u2069", "Jean\u200BDupont",
      "Jean\u200DDupont", "Jean\u2028Dupont", "Jean\u0000Dupont", "Jean\nDupont", "<b>Jean</b>", "Jean\uFEFFDupont",
    ]) {
      expect(normalizeHolder(bad)).toBeNull();
    }
  });
});
