import { describe, expect, it } from "vitest";
import { apiPostWithStatus } from "../src/apiClient";
import { createVerificationTracker, isPushVerify, notificationType, readChallenge, shouldResync, VERIFY_WINDOW_MS } from "../src/pushVerify";
import { pathFromNotificationData } from "../src/deepLinks";

const CHALLENGE = "A".repeat(43);
const TOKEN = "ExponentPushToken[abcdefghijklmnop]";
const data = (challenge: unknown = CHALLENGE) => ({ type: "push_verify", challenge });

describe("lecture des notifications", () => {
  it("type et défi", () => {
    expect(notificationType({ type: "ride_available" })).toBe("ride_available");
    expect(notificationType(null)).toBeNull();
    expect(notificationType("x")).toBeNull();
    expect(isPushVerify(data())).toBe(true);
    expect(isPushVerify({ type: "ride_available" })).toBe(false);
    expect(readChallenge(data())).toBe(CHALLENGE);
  });
  it("défi de forme invalide : rejeté", () => {
    for (const bad of ["court", "A".repeat(44), "A".repeat(42) + "!", 42, null, "A".repeat(42) + " "]) {
      expect(readChallenge(data(bad))).toBeNull();
    }
    expect(readChallenge({ type: "push_verify" })).toBeNull();
    expect(readChallenge({ type: "ride_available", challenge: CHALLENGE })).toBeNull();
  });
  it("push_verify n'est jamais routé : accueil", () => {
    expect(pathFromNotificationData({ type: "push_verify", challenge: CHALLENGE, bookingId: "abc" })).toBe("/");
  });
  it("ride_available mène au détail de la course", () => {
    expect(pathFromNotificationData({ type: "ride_available", bookingId: "abc123" })).toBe("/course/abc123");
    expect(pathFromNotificationData({ type: "ride_available", bookingId: "../x" })).toBe("/");
  });
});

describe("vérification d'appareil (202)", () => {
  it("sans 202 reçu : aucun envoi, même avec un défi valide", () => {
    const tracker = createVerificationTracker();
    expect(tracker.isWaiting()).toBe(false);
    expect(tracker.consume(data(), "u1")).toBeNull();
  });

  it("après un 202 : défi renvoyé avec le jeton de l'appareil, une seule fois", () => {
    const tracker = createVerificationTracker();
    tracker.expect(TOKEN, "u1");
    expect(tracker.isWaiting()).toBe(true);
    expect(tracker.consume(data(), "u1")).toEqual({ token: TOKEN, challenge: CHALLENGE });
    expect(tracker.consume(data(), "u1")).toBeNull(); // usage unique
    expect(tracker.isWaiting()).toBe(false);
  });

  it("défi invalide ou autre type : l'attente est conservée", () => {
    const tracker = createVerificationTracker();
    tracker.expect(TOKEN, "u1");
    expect(tracker.consume(data("court"), "u1")).toBeNull();
    expect(tracker.consume({ type: "ride_available", bookingId: "abc" }, "u1")).toBeNull();
    expect(tracker.isWaiting()).toBe(true);
  });

  it("202 trop ancien : ignoré", () => {
    let now = 1_000_000;
    const tracker = createVerificationTracker(() => now);
    tracker.expect(TOKEN, "u1");
    now += VERIFY_WINDOW_MS + 1;
    expect(tracker.isWaiting()).toBe(false);
    expect(tracker.consume(data(), "u1")).toBeNull();
  });

  it("déconnexion : l'attente est effacée", () => {
    const tracker = createVerificationTracker();
    tracker.expect(TOKEN, "u1");
    tracker.clear();
    expect(tracker.consume(data(), "u1")).toBeNull();
  });
});

describe("réponse 202 de /api/push/register", () => {
  it("le code HTTP est transmis (202 = vérification, 200 = enregistré)", async () => {
    const fake = (status: number, body: unknown) => async () => ({ ok: status < 300, status, json: async () => body });
    const accepted = await apiPostWithStatus("https://staging.example.test", "/api/push/register", "jeton", { token: TOKEN }, fake(202, { registered: false, verification: "sent" }));
    expect(accepted.status).toBe(202);
    const done = await apiPostWithStatus("https://staging.example.test", "/api/push/register", "jeton", { token: TOKEN }, fake(200, { registered: true }));
    expect(done.status).toBe(200);
  });
  it("429 (trop de vérifications) : erreur avec le message du serveur", async () => {
    const res = async () => ({ ok: false, status: 429, json: async () => ({ error: "Trop de vérifications, réessayez plus tard.", code: "TOO_MANY_CHALLENGES" }) });
    await expect(apiPostWithStatus("https://staging.example.test", "/api/push/register", "jeton", {}, res)).rejects.toMatchObject({
      status: 429,
      code: "TOO_MANY_CHALLENGES",
    });
  });
  it("le jeton Firebase est envoyé, aucun identifiant de compte dans le corps", async () => {
    let seen: { url: string; init: { headers: Record<string, string>; body?: string } } | null = null;
    await apiPostWithStatus("https://staging.example.test", "/api/push/verify", "jeton-firebase", { token: TOKEN, challenge: CHALLENGE }, async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, json: async () => ({ registered: true }) };
    });
    expect(seen!.init.headers.Authorization).toBe("Bearer jeton-firebase");
    expect(Object.keys(JSON.parse(seen!.init.body!))).toEqual(["token", "challenge"]);
  });
});

describe("réenregistrement au premier plan", () => {
  it("espacé d'un intervalle minimal", () => {
    expect(shouldResync(null, 1000, 30_000)).toBe(true);
    expect(shouldResync(1000, 20_000, 30_000)).toBe(false);
    expect(shouldResync(1000, 31_000, 30_000)).toBe(true);
  });
});
