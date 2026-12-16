// QA hostile M4b2 (appli Client) : saisie du numéro et du code, compte à rebours, messages d'erreur, pays.
import { describe, expect, it } from "vitest";
import { allowedCountryOf, isAllowedPhone } from "../src/phoneCountries";
import { normalizePhone } from "../src/phone";
import {
  RESEND_DELAY_SECONDS,
  describeServerPhoneError,
  describeSmsAuthError,
  isCompleteCode,
  isNumberInUseError,
  normalizeCode,
  resendWaitSeconds,
  SMS_GENERIC_ERROR,
} from "../src/phoneVerification";

describe("compte à rebours", () => {
  const t = 1_000_000;
  it("frontières : 60 s à l'envoi, 1 s à 59,001 s, 0 à exactement 60 s", () => {
    expect(resendWaitSeconds(t, t)).toBe(60);
    expect(resendWaitSeconds(t, t + 59_001)).toBe(1);
    expect(resendWaitSeconds(t, t + 59_999)).toBe(1);
    expect(resendWaitSeconds(t, t + 60_000)).toBe(0);
    expect(resendWaitSeconds(t, t + 3_600_000)).toBe(0);
  });
  it("horloge qui recule : jamais plus de 60 s (pas de blocage de 1 h)", () => {
    expect(resendWaitSeconds(t, t - 3_600_000)).toBe(60);
  });
  it("aucun envoi : 0 ; valeurs absurdes : pas de NaN affiché", () => {
    expect(resendWaitSeconds(null, t)).toBe(0);
    expect(Number.isNaN(resendWaitSeconds(Number.NaN, t))).toBe(false);
    expect(Number.isNaN(resendWaitSeconds(t, Number.NaN))).toBe(false);
  });
  it("même délai que le serveur", () => expect(RESEND_DELAY_SECONDS).toBe(60));
});

describe("saisie du code", () => {
  it.each([
    ["123456", "123456"],
    ["123 456", "123456"],
    ["123-456", "123456"],
    ["12 34 56", "123456"],
    ["1234567890", "123456"],
    ["code: 654321.", "654321"],
    ["", ""],
    ["abcdef", ""],
    ["١٢٣٤٥٦", ""], // chiffres arabo-indiens : ignorés (Firebase attend de l'ASCII)
    ["１２３４５６", ""], // pleine chasse
    ["12\u200b34\u200b56", "123456"],
    ["12345\n", "12345"],
  ])("normalizeCode(%j) = %j", (input, out) => expect(normalizeCode(input)).toBe(out));

  it("entrée énorme : tronquée, rapide", () => {
    const t0 = Date.now();
    expect(normalizeCode("7".repeat(5_000_000))).toBe("777777");
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("isCompleteCode : exactement 6 chiffres ASCII", () => {
    for (const ok of ["000000", "123456"]) expect(isCompleteCode(ok)).toBe(true);
    for (const ko of ["", "12345", "1234567", "12345a", "١٢٣٤٥٦", "12345\n", " 12345", "1234 56"]) expect(isCompleteCode(ko)).toBe(false);
  });
});

describe("messages d'erreur", () => {
  it("clé de prototype ou valeur étrange : message générique, jamais d'exception ni de fuite", () => {
    for (const code of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "", 0, null, undefined, {}, []]) {
      expect(describeSmsAuthError({ code })).toBe(SMS_GENERIC_ERROR);
    }
    for (const e of [null, undefined, "auth/invalid-verification-code", 42, new Error("secret technique"), { message: "auth/x" }]) {
      expect(describeSmsAuthError(e)).toBe(SMS_GENERIC_ERROR);
    }
  });

  it("le texte technique de l'erreur n'est jamais repris", () => {
    const msg = describeSmsAuthError({ code: "auth/invalid-verification-code", message: "Firebase: Error (auth/invalid-verification-code). apiKey=AIza123" });
    expect(msg).not.toContain("AIza");
    expect(msg).not.toContain("Firebase");
  });

  it("erreur serveur : 429 inconnu, 500, 503, code inconnu, retryAfter absurde", () => {
    expect(describeServerPhoneError({ status: 429, code: "autre" })).toMatch(/Trop de demandes/);
    expect(describeServerPhoneError({ status: 503 })).toMatch(/momentanément/);
    expect(describeServerPhoneError({ status: 400, code: "__proto__" })).toBe(SMS_GENERIC_ERROR);
    expect(describeServerPhoneError(null)).toBe(SMS_GENERIC_ERROR);
    expect(describeServerPhoneError({ code: "resend_too_soon", retryAfterSeconds: 12.2 })).toBe("Patientez 13 s avant de redemander un code.");
    expect(describeServerPhoneError({ code: "resend_too_soon", retryAfterSeconds: -5 })).toBe("Patientez avant de redemander un code.");
    expect(describeServerPhoneError({ code: "resend_too_soon", retryAfterSeconds: Number.NaN })).toBe("Patientez avant de redemander un code.");
  });

  it("chaque code d'erreur renvoyé par le serveur a un message dédié en français", () => {
    for (const code of ["invalid_phone", "country_not_allowed", "resend_too_soon", "number_hourly_limit", "number_daily_limit", "device_daily_limit", "account_daily_limit", "phone_not_verified", "not_authorized", "profile_required", "not_client", "unauthenticated", "server_error"]) {
      const msg = describeServerPhoneError({ code, status: 400 });
      expect(msg, code).not.toBe(SMS_GENERIC_ERROR);
      expect(msg, code).toMatch(/[a-zé]/i);
    }
  });

  it("numéro déjà utilisé : détecté pour les trois codes, pas pour les autres", () => {
    for (const c of ["auth/credential-already-in-use", "auth/account-exists-with-different-credential", "auth/phone-number-already-exists"]) expect(isNumberInUseError({ code: c })).toBe(true);
    for (const c of ["auth/invalid-verification-code", "", undefined]) expect(isNumberInUseError({ code: c })).toBe(false);
    expect(isNumberInUseError(null)).toBe(false);
  });
});

describe("saisie du numéro -> E.164 -> pays autorisé", () => {
  const ok = (input: string, dial?: string) => {
    const e = normalizePhone(input, dial);
    return e && isAllowedPhone(e) ? e : null;
  };
  it.each([
    ["06 12 34 56 78", undefined, "+33612345678"],
    ["0612345678", "+33", "+33612345678"],
    ["6 12 34 56 78", "+33", "+33612345678"],
    ["+33 (0)6 12 34 56 78", undefined, "+33612345678"],
    ["0033 6 12 34 56 78", undefined, "+33612345678"],
    ["+33 06 12 34 56 78", undefined, "+33612345678"],
    ["07911 123456", "+44", "+447911123456"],
    ["(415) 555-2671", "+1", "+14155552671"],
    ["050 123 4567", "+971", "+971501234567"],
    ["0612345678", "+212", "+212612345678"],
  ])("%j (%s) -> %s", (input, dial, out) => expect(ok(input, dial)).toBe(out));

  it.each([
    ["8 numéro spécial français", "0812345678", "+33"],
    ["Russie", "9123456789", "+7"],
    ["Turquie", "05321234567", "+90"],
    ["Algérie", "0550123456", "+213"],
    ["Réunion par indicatif", "+262692123456", undefined],
    ["Guadeloupe par 00", "00590690123456", undefined],
    ["Martinique", "+596696123456", undefined],
    ["Guyane", "+594694123456", undefined],
    ["unicode", "٠٦١٢٣٤٥٦٧٨", "+33"],
    ["pleine chasse", "０６１２３４５６７８", "+33"],
    ["lettres", "06 12 34 56 7a", "+33"],
    ["vide", "", "+33"],
    ["plus seul", "+", undefined],
    ["trop long", "0".repeat(41), "+33"],
    ["indicatif invalide", "0612345678", "abc"],
    ["indicatif avec zéro", "0612345678", "+033"],
    ["indicatif à 5 chiffres", "0612345678", "+12345"],
    ["07 français sans fin (8 chiffres)", "0712345", "+33"],
  ])("refusé : %s (%j, indicatif %s)", (_n, input, dial) => expect(ok(input, dial as string | undefined)).toBeNull());

  it("espaces et zéros superflus : 00 33 / 0 0 33 / 000 33", () => {
    expect(normalizePhone("00 33 6 12 34 56 78")).toBe("+33612345678");
    expect(normalizePhone("0 0 33 6 12 34 56 78")).toBe("+33612345678");
    expect(normalizePhone("000 33 6 12 34 56 78")).toBeNull();
    expect(normalizePhone("+0033612345678")).toBeNull();
  });

  it("l'appli et le serveur se rejoignent sur l'indicatif : tout numéro accepté par l'appli a un pays", () => {
    for (const e of ["+33612345678", "+447911123456", "+14155552671", "+212612345678", "+971501234567", "+353851234567"]) {
      expect(allowedCountryOf(e)).not.toBeNull();
    }
  });
});
