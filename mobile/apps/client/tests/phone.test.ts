import { describe, expect, it } from "vitest";
import { formatFrenchPhone, normalizeFrenchPhone } from "../src/phone";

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
    ]) {
      expect(normalizeFrenchPhone(input), input).toBe("+33612345678");
    }
    expect(normalizeFrenchPhone("07 98 76 54 32")).toBe("+33798765432");
  });

  it("formats refusés", () => {
    for (const input of [
      "",
      "   ",
      "0612",
      "06123456789",
      "01 23 45 67 89",
      "+44 7911 123456",
      "+33 1 23 45 67 89",
      "12 34 56 78 90",
      "06 12 34 56 7a",
      "+3306123456",
      "abc",
      "06 12 34 56 78; --",
      "0".repeat(60),
    ]) {
      expect(normalizeFrenchPhone(input), input).toBeNull();
    }
  });

  it("valeurs non textuelles refusées", () => {
    for (const input of [null, undefined, 612345678, {}, ["0612345678"]]) expect(normalizeFrenchPhone(input)).toBeNull();
  });

  it("affichage lisible", () => {
    expect(formatFrenchPhone("+33612345678")).toBe("+33 6 12 34 56 78");
    expect(formatFrenchPhone("+447911123456")).toBe("+447911123456");
  });
});
