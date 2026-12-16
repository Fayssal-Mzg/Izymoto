import { describe, expect, it } from "vitest";
import { DIAL_CODES, formatPhone, normalizeDialCode, normalizePhone } from "../src/phone";

describe("téléphone français", () => {
  it("formats acceptés -> E.164", () => {
    for (const input of [
      "06 12 34 56 78",
      "0612345678",
      "06.12.34.56.78",
      "06-12-34-56-78",
      "+33 6 12 34 56 78",
      "+33612345678",
      "0033612345678",
      "+33 (0)6 12 34 56 78",
      "  06 12 34 56 78  ",
      "6 12 34 56 78",
    ]) {
      expect(normalizePhone(input), input).toBe("+33612345678");
    }
    expect(normalizePhone("07 98 76 54 32")).toBe("+33798765432");
  });

  it("fixes français acceptés (D-030), numéros spéciaux 08 refusés", () => {
    expect(normalizePhone("01 23 45 67 89")).toBe("+33123456789");
    expect(normalizePhone("04 91 00 00 00")).toBe("+33491000000");
    expect(normalizePhone("+33 9 12 34 56 78")).toBe("+33912345678");
    expect(normalizePhone("08 05 12 34 56")).toBeNull();
  });

  it("formats refusés", () => {
    for (const input of [
      "",
      "   ",
      "0612",
      "06123456789",
      "+33 0 23 45 67 89",
      "12 34 56 78 90",
      "06 12 34 56 7a",
      "+3306123456",
      "abc",
      "06 12 34 56 78; --",
      "0".repeat(60),
      "+",
      "+0612345678",
    ]) {
      expect(normalizePhone(input), input).toBeNull();
    }
  });

  it("valeurs non textuelles refusées", () => {
    for (const input of [null, undefined, 612345678, {}, ["0612345678"]]) expect(normalizePhone(input)).toBeNull();
  });
});

describe("téléphone international (D-030)", () => {
  it("saisie internationale complète -> E.164", () => {
    expect(normalizePhone("+44 7911 123456")).toBe("+447911123456");
    expect(normalizePhone("+1 (415) 555-2671")).toBe("+14155552671");
    expect(normalizePhone("+971 50 123 4567")).toBe("+971501234567");
    expect(normalizePhone("00971501234567")).toBe("+971501234567");
    expect(normalizePhone("+212 6 61 23 45 67")).toBe("+212661234567");
  });

  it("indicatif choisi + numéro national", () => {
    expect(normalizePhone("07911 123456", "+44")).toBe("+447911123456");
    expect(normalizePhone("050 123 4567", "+971")).toBe("+971501234567");
    expect(normalizePhone("415 555 2671", "+1")).toBe("+14155552671");
    expect(normalizePhone("06 12 34 56 78", "+33")).toBe("+33612345678");
    // Italie : le 0 initial fait partie du numéro.
    expect(normalizePhone("06 1234 5678", "+39")).toBe("+390612345678");
  });

  it("un numéro saisi avec « + » prime sur l'indicatif choisi", () => {
    expect(normalizePhone("+44 7911 123456", "+33")).toBe("+447911123456");
    expect(normalizePhone("+33 6 12 34 56 78", "+44")).toBe("+33612345678");
  });

  it("longueur E.164 : 8 à 15 chiffres", () => {
    expect(normalizePhone("+1234567")).toBeNull(); // 7 chiffres
    expect(normalizePhone("+12345678")).toBe("+12345678"); // 8 chiffres
    expect(normalizePhone("+123456789012345")).toBe("+123456789012345"); // 15 chiffres
    expect(normalizePhone("+1234567890123456")).toBeNull(); // 16 chiffres
  });

  it("indicatif libre", () => {
    expect(normalizeDialCode("+44")).toBe("+44");
    expect(normalizeDialCode(" + 971 ")).toBe("+971");
    for (const bad of ["44", "+", "+0", "+12345", "++44", "+4a", "", null, 44, "+44; DROP"]) expect(normalizeDialCode(bad), String(bad)).toBeNull();
    expect(normalizePhone("07911123456", "44")).toBeNull();
    expect(normalizePhone("07911123456", "+")).toBeNull();
  });

  it("la liste de tête contient les pays demandés, +33 en premier", () => {
    expect(DIAL_CODES[0]).toEqual({ label: "France", code: "+33" });
    expect(DIAL_CODES.map((d) => d.code)).toEqual(["+33", "+44", "+1", "+971", "+966", "+974", "+212", "+41", "+32", "+49", "+34", "+39"]);
  });

  it("affichage lisible", () => {
    expect(formatPhone("+33612345678")).toBe("+33 6 12 34 56 78");
    expect(formatPhone("+33123456789")).toBe("+33 1 23 45 67 89");
    expect(formatPhone("+447911123456")).toBe("+447911123456");
  });
});
