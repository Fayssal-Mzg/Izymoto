import { describe, expect, it } from "vitest";
import { shouldDisplayNotification } from "../src/notificationFilter";

const isVerify = (data: unknown) => (data as { type?: unknown } | null)?.type === "push_verify";

describe("affichage des notifications au premier plan", () => {
  it("aucun compte client actif : rien n'est affiché", () => {
    expect(shouldDisplayNotification(null, { type: "x" }, isVerify)).toBe(false);
    expect(shouldDisplayNotification(null, undefined, isVerify)).toBe(false);
  });
  it("compte actif, sans uid dans la notification : affichée (le serveur n'en envoie pas)", () => {
    expect(shouldDisplayNotification("u1", { type: "ride_available", bookingId: "b" }, isVerify)).toBe(true);
    expect(shouldDisplayNotification("u1", null, isVerify)).toBe(true);
  });
  it("uid destinataire identique : affichée ; différent : masquée", () => {
    expect(shouldDisplayNotification("u1", { uid: "u1" }, isVerify)).toBe(true);
    expect(shouldDisplayNotification("u1", { uid: "u2" }, isVerify)).toBe(false);
    expect(shouldDisplayNotification("u1", { recipientUid: "u2" }, isVerify)).toBe(false);
    expect(shouldDisplayNotification("u1", { uid: "u1", recipientUid: "u2" }, isVerify)).toBe(false);
    expect(shouldDisplayNotification("u1", { uid: 5 }, isVerify)).toBe(false);
  });
  it("push_verify jamais affichée", () => {
    expect(shouldDisplayNotification("u1", { type: "push_verify", challenge: "c" }, isVerify)).toBe(false);
  });
});
