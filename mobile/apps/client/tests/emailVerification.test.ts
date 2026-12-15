import { describe, expect, it } from "vitest";
import { needsEmailVerification, RESEND_INTERVAL_MS, resendWaitSeconds } from "../src/emailVerification";

describe("limite de renvoi du lien de vérification", () => {
  it("premier envoi autorisé", () => {
    expect(resendWaitSeconds(undefined, 1_000_000)).toBe(0);
    expect(resendWaitSeconds(Number.NaN, 1_000_000)).toBe(0);
  });
  it("une fois par minute", () => {
    const t = 1_000_000;
    expect(resendWaitSeconds(t, t)).toBe(60);
    expect(resendWaitSeconds(t, t + 1)).toBe(60);
    expect(resendWaitSeconds(t, t + 30_000)).toBe(30);
    expect(resendWaitSeconds(t, t + RESEND_INTERVAL_MS - 1)).toBe(1);
    expect(resendWaitSeconds(t, t + RESEND_INTERVAL_MS)).toBe(0);
    expect(resendWaitSeconds(t, t + RESEND_INTERVAL_MS * 5)).toBe(0);
  });
  it("horloge reculée : attente bornée à l'intervalle", () => {
    expect(resendWaitSeconds(2_000_000, 1_000_000)).toBe(60);
  });
});

describe("compte à vérifier", () => {
  const password = [{ providerId: "password" }] as never;
  it("e-mail / mot de passe non vérifié : oui", () => {
    expect(needsEmailVerification({ email: "a@b.fr", emailVerified: false, providerData: password })).toBe(true);
  });
  it("vérifié, sans e-mail, Google ou Apple : non", () => {
    expect(needsEmailVerification({ email: "a@b.fr", emailVerified: true, providerData: password })).toBe(false);
    expect(needsEmailVerification({ email: null, emailVerified: false, providerData: password })).toBe(false);
    expect(needsEmailVerification({ email: "a@b.fr", emailVerified: false, providerData: [{ providerId: "google.com" }] as never })).toBe(false);
    expect(needsEmailVerification({ email: "a@b.fr", emailVerified: false, providerData: [{ providerId: "apple.com" }] as never })).toBe(false);
  });
});
