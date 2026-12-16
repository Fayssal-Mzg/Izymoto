import { describe, expect, it } from "vitest";
import { ALLOWED_COUNTRIES, allowedCountryOf, isAllowedPhone } from "../src/phoneCountries";
import {
  CODE_LENGTH,
  RESEND_DELAY_SECONDS,
  describeServerPhoneError,
  describeSmsAuthError,
  isCompleteCode,
  isNumberInUseError,
  normalizeCode,
  resendWaitSeconds,
} from "../src/phoneVerification";
import { isPhoneVerified, resolveClientGate } from "../src/profile";

describe("pays autorisés (appli)", () => {
  it("accepte les pays de la liste (D-034)", () => {
    for (const n of ["+33612345678", "+447911123456", "+41791234567", "+14155552671", "+971501234567", "+212612345678", "+4915112345678", "+34612345678"]) {
      expect(isAllowedPhone(n), n).toBe(true);
    }
  });
  it("refuse les autres indicatifs", () => {
    for (const n of ["+8613800138000", "+919876543210", "+2348012345678", "+905321234567", "+79123456789", "+590690123456", "+213550123456", "0612345678", "+33"]) {
      expect(isAllowedPhone(n), n).toBe(false);
    }
  });
  it("la liste couvre 27 pays de l'UE + GB CH NO IS LI MC AD US AE SA QA KW BH OM MA", () => {
    expect(ALLOWED_COUNTRIES).toHaveLength(27 + 15);
    expect(allowedCountryOf("+33612345678")).toBe("FR");
  });
});

describe("code et délai de renvoi", () => {
  it("normalise le code saisi (chiffres seulement, 6 au plus)", () => {
    expect(normalizeCode("123 456")).toBe("123456");
    expect(normalizeCode("12-34-56-78")).toBe("123456");
    expect(normalizeCode("abc")).toBe("");
    expect(CODE_LENGTH).toBe(6);
  });
  it("code complet = 6 chiffres", () => {
    expect(isCompleteCode("123456")).toBe(true);
    expect(isCompleteCode("12345")).toBe(false);
    expect(isCompleteCode("1234567")).toBe(false);
    expect(isCompleteCode("12345a")).toBe(false);
  });
  it("délai de 60 s entre deux envois", () => {
    expect(RESEND_DELAY_SECONDS).toBe(60);
    expect(resendWaitSeconds(null, 1000)).toBe(0);
    expect(resendWaitSeconds(0, 0)).toBe(60);
    expect(resendWaitSeconds(0, 59_000)).toBe(1);
    expect(resendWaitSeconds(0, 60_000)).toBe(0);
    expect(resendWaitSeconds(100_000, 90_000)).toBe(60); // horloge reculée : jamais plus que le délai
  });
});

describe("messages d'erreur", () => {
  it("erreurs Firebase connues", () => {
    expect(describeSmsAuthError({ code: "auth/invalid-verification-code" })).toContain("Code incorrect");
    expect(describeSmsAuthError({ code: "auth/code-expired" })).toContain("expiré");
    expect(describeSmsAuthError({ code: "auth/credential-already-in-use" })).toContain("autre compte");
    expect(describeSmsAuthError({ code: "auth/too-many-requests" })).toContain("Trop de tentatives");
  });
  it("erreur inconnue ou sans code : message générique, jamais le texte technique", () => {
    expect(describeSmsAuthError(new Error("secret technique 123"))).not.toContain("secret");
    expect(describeSmsAuthError({ code: "constructor" })).toBe(describeSmsAuthError(null));
    expect(describeSmsAuthError({ code: "auth/xyz" })).toBe(describeSmsAuthError(undefined));
  });
  it("numéro déjà utilisé par un autre compte", () => {
    expect(isNumberInUseError({ code: "auth/credential-already-in-use" })).toBe(true);
    expect(isNumberInUseError({ code: "auth/account-exists-with-different-credential" })).toBe(true);
    expect(isNumberInUseError({ code: "auth/invalid-verification-code" })).toBe(false);
    expect(isNumberInUseError(null)).toBe(false);
  });
  it("erreurs serveur", () => {
    expect(describeServerPhoneError({ code: "country_not_allowed" })).toContain("pays");
    expect(describeServerPhoneError({ code: "resend_too_soon", retryAfterSeconds: 42 })).toContain("42 s");
    expect(describeServerPhoneError({ code: "number_daily_limit", status: 429 })).toContain("demain");
    expect(describeServerPhoneError({ code: "x", status: 429 })).toContain("Trop de demandes");
    expect(describeServerPhoneError({ code: "x", status: 503 })).toContain("momentanément");
    expect(describeServerPhoneError({ code: "toString" })).toBe(describeServerPhoneError(undefined));
  });
});

describe("numéro vérifié dans le profil (lu seulement)", () => {
  const base = { displayName: "Ada L", phoneNumber: "+33612345678" };
  it("vérifié : phoneVerified vrai et même numéro", () => {
    expect(isPhoneVerified({ ...base, phoneVerified: true, phoneVerifiedNumber: "+33612345678" })).toBe(true);
  });
  it("non vérifié : champ absent, faux, ou autre type", () => {
    expect(isPhoneVerified(base)).toBe(false);
    expect(isPhoneVerified({ ...base, phoneVerified: false, phoneVerifiedNumber: "+33612345678" })).toBe(false);
    expect(isPhoneVerified({ ...base, phoneVerified: "true", phoneVerifiedNumber: "+33612345678" })).toBe(false);
    expect(isPhoneVerified({ ...base, phoneVerified: 1, phoneVerifiedNumber: "+33612345678" })).toBe(false);
  });
  it("numéro modifié depuis la vérification : plus vérifié", () => {
    expect(isPhoneVerified({ ...base, phoneNumber: "+33798765432", phoneVerified: true, phoneVerifiedNumber: "+33612345678" })).toBe(false);
    expect(isPhoneVerified({ ...base, phoneVerified: true })).toBe(false);
  });
  it("profil ancien « 06… » : comparé en E.164", () => {
    expect(isPhoneVerified({ displayName: "A", phoneNumber: "06 12 34 56 78", phoneVerified: true, phoneVerifiedNumber: "+33612345678" })).toBe(true);
  });
  it("la décision de session porte phoneVerified", () => {
    expect(resolveClientGate({ ...base, phoneVerified: true, phoneVerifiedNumber: "+33612345678" })).toEqual({ kind: "active", displayName: "Ada L", phoneNumber: "+33612345678", phoneVerified: true });
    expect(resolveClientGate(base)).toEqual({ kind: "active", displayName: "Ada L", phoneNumber: "+33612345678", phoneVerified: false });
  });
});
