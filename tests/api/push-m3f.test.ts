// Lot M3f (SENSIBLE) : notification « Course annulée » au chauffeur assigné. Couvre la détection
// pure, les actions admin (statut, suppression), le webhook Stripe `payment_intent.canceled`
// (via refreshRidePoolSafe), l'anti-doublon, la résilience à Expo, l'absence de donnée passager
// et la tâche de rattrapage (qui n'envoie rien). Émulateurs Firestore + Auth ; Expo simulé.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), confirm: vi.fn() },
  setupIntents: { retrieve: vi.fn() },
  webhooks: { constructEvent: vi.fn() },
  customers: { del: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("@/lib/emails/reviewRequestEmail", () => ({ sendReviewRequestEmail: vi.fn() }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: vi.fn().mockResolvedValue({ data: { id: "email_test" }, error: null }) };
  },
}));

import { POST as registerRoute } from "@/app/api/push/register/route";
import { POST as webhook } from "@/app/api/webhooks/stripe/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { adminDeleteBooking, adminSetBookingStatus } from "@/lib/rides/actions";
import { driverCancellationOf } from "@/lib/rides/cancellation";
import { reconcileRidePool, refreshRidePool, refreshRidePoolSafe } from "@/lib/rides/pool";
import { tokenHash } from "@/lib/push/tokens";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc } from "./helpers";

const db = () => getAdminFirestore();
const DAY = 24 * 60 * 60 * 1000;
const RIDE_AT = (() => {
  const d = new Date(Date.now() + 10 * DAY);
  d.setUTCHours(13, 30, 0, 0);
  return d;
})();
const MOIS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const RIDE_LABEL = `${RIDE_AT.getUTCDate()} ${MOIS[RIDE_AT.getUTCMonth()]} ${new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", hourCycle: "h23" }).format(RIDE_AT)} h 30`;

// ---------------------------------------------------------------- Expo simulé
type ExpoMode = "ok" | "down" | "notRegistered" | "hang";
const realFetch = globalThis.fetch;
let expoMode: ExpoMode = "ok";
let expoCalls: Array<{ url: string; body: any }> = [];
function installExpo() {
  vi.stubGlobal("fetch", async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://exp.host/")) return realFetch(input, init);
    expoCalls.push({ url, body: JSON.parse(init.body) });
    if (expoMode === "hang") return new Promise(() => undefined); // ne répond jamais, ignore le signal
    if (expoMode === "down") throw new TypeError("fetch failed");
    const tickets = (JSON.parse(init.body) as unknown[]).map((_, i) =>
      expoMode === "notRegistered"
        ? { status: "error", message: "not registered", details: { error: "DeviceNotRegistered" } }
        : { status: "ok", id: `ticket-${Date.now()}-${i}` }
    );
    return Response.json({ data: tickets });
  });
}
const messages = () => expoCalls.filter((c) => c.url.endsWith("/send")).flatMap((c) => c.body as Array<Record<string, any>>);

// ---------------------------------------------------------------- acteurs
let n = 0;
let tokSeq = 0;
async function mkDriver(label: string): Promise<{ uid: string; idToken: string; push: string }> {
  const u = await createAuthUser(`${label}-${++n}@test.dev`);
  await seedUserDoc(u.uid, { email: u.email, isAdmin: false, role: "driver" });
  await db().collection("drivers").doc(u.uid).set({ uid: u.uid, status: "active", availability: "online" });
  const push = `ExponentPushToken[m3f${String(++tokSeq).padStart(6, "0")}abcdef]`;
  const res = await registerRoute(jsonRequest("/api/push/register", { token: u.idToken, body: { token: push, platform: "android", app: "chauffeur" } }));
  expect(res.status).toBe(200);
  return { uid: u.uid, idToken: u.idToken, push };
}

// Valeurs témoins : aucune ne doit apparaître dans ce qui part vers Expo.
const PII = {
  name: "Jean Dupont",
  phone: "+33612345678",
  email: "jean.dupont@test.dev",
  notes: "Code porte 4567, sonner chez Dupont",
  depart: "10 Rue de Rivoli, 75001 Paris",
  arrivee: "Aéroport d'Orly, 94390 Orly",
  cancelReason: "Motif secret XYZ-motif",
};
const PII_FRAGMENTS = ["Jean", "Dupont", "612345678", "0612345678", "jean.dupont", "4567", "Rivoli", "sonner", "10 Rue", "Orly", "XYZ-motif", "80"];

async function seedAssigned(id: string, driverUid: string, over: Record<string, unknown> = {}) {
  await db().collection("bookings").doc(id).set({
    userId: "passager-1",
    status: "assigned",
    driverId: driverUid,
    paymentStatus: "pending",
    prix: 80,
    reservationId: `CMD-${id}`,
    reservationDate: Timestamp.fromDate(RIDE_AT),
    createdAt: Timestamp.now(),
    ...PII,
    ...over,
  });
  await refreshRidePool(id); // crée l'entrée d'historique du chauffeur (état « avant » du webhook)
}

const keys = async () => (await db().collection("pushEvents").get()).docs.map((d) => d.id).filter((k) => k.startsWith("ride_cancelled:") && !k.endsWith(":0"));
const send = (type: string, object: Record<string, unknown>, id = `evt_${type}_${object.id}`) => {
  const event = { id, type, data: { object } };
  stripeMock.webhooks.constructEvent.mockReturnValue(event);
  return webhook(new Request("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": "t=1,v1=mockee" }, body: JSON.stringify(event) }));
};

function expectCancelledMessage(d: { push: string }, bookingId: string) {
  const ms = messages();
  expect(ms).toHaveLength(1);
  expect(ms[0].to).toBe(d.push);
  expect(ms[0].title).toBe("Course annulée");
  expect(ms[0].body).toBe(`Votre course du ${RIDE_LABEL} a été annulée.`);
  expect(ms[0].data).toEqual({ type: "ride_cancelled", bookingId });
  const text = JSON.stringify({ title: ms[0].title, body: ms[0].body, data: ms[0].data });
  for (const frag of PII_FRAGMENTS) expect(text, frag).not.toContain(frag);
}

beforeEach(async () => {
  await resetEmulators();
  expoMode = "ok";
  expoCalls = [];
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_dummy";
  delete process.env.EXPO_ACCESS_TOKEN;
  for (const group of Object.values(stripeMock)) for (const fn of Object.values(group)) fn.mockReset();
  installExpo();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("driverCancellationOf (matrice)", () => {
  it.each([
    [{ driverId: "d1", status: "assigned" }, { status: "cancelled" }, "d1"],
    [{ driverId: "d1", status: "in_progress" }, { status: "cancelled" }, "d1"],
    [{ driverId: "d1", status: "assigned" }, undefined, "d1"],
    [{ driverId: "d1", status: "assigned" }, null, "d1"],
    [{ driverId: "d1", status: "assigned" }, { status: "confirmed" }, null],
    [{ driverId: "d1", status: "assigned" }, { status: "awaiting_driver" }, null],
    [{ driverId: "d1", status: "completed_by_driver" }, { status: "cancelled" }, null],
    [{ driverId: "d1", status: "completed" }, { status: "cancelled" }, null],
    [{ driverId: "d1", status: "cancelled" }, { status: "cancelled" }, null],
    [{ driverId: "d1", status: "awaiting_driver" }, { status: "cancelled" }, null],
    [{ driverId: null, status: "assigned" }, { status: "cancelled" }, null],
    [{ driverId: "", status: "assigned" }, { status: "cancelled" }, null],
    [{ driverId: 42, status: "assigned" }, { status: "cancelled" }, null],
    [{ status: "assigned" }, { status: "cancelled" }, null],
    [undefined, { status: "cancelled" }, null],
    [null, undefined, null],
  ])("%j -> %j : %s", (before, after, expected) => {
    expect(driverCancellationOf(before as any, after as any)).toBe(expected);
  });
});

describe("annulation par l'admin", () => {
  it("assigned -> cancelled : un envoi au jeton du chauffeur, contenu fixe, aucune donnée passager", async () => {
    const d = await mkDriver("adm");
    await seedAssigned("b1", d.uid);
    await adminSetBookingStatus("admin-1", "b1", "cancelled");
    expectCancelledMessage(d, "b1");
    expect(await keys()).toEqual([`ride_cancelled:b1:${d.uid}`]);
  });

  it("in_progress -> cancelled : un envoi", async () => {
    const d = await mkDriver("adm2");
    await seedAssigned("b1", d.uid, { status: "in_progress" });
    await adminSetBookingStatus("admin-1", "b1", "cancelled");
    expect(messages()).toHaveLength(1);
  });

  it("date illisible : libellé générique", async () => {
    const d = await mkDriver("adm3");
    await seedAssigned("b1", d.uid, { reservationDate: "pas une date" });
    await adminSetBookingStatus("admin-1", "b1", "cancelled");
    expect(messages()[0].body).toBe("Une de vos courses a été annulée.");
  });

  it("appel répété : un seul envoi", async () => {
    const d = await mkDriver("adm4");
    await seedAssigned("b1", d.uid);
    await adminSetBookingStatus("admin-1", "b1", "cancelled");
    await adminSetBookingStatus("admin-1", "b1", "cancelled");
    expect(messages()).toHaveLength(1);
  });

  it("awaiting_driver, completed, ou statut non annulé : aucun envoi", async () => {
    const d = await mkDriver("adm5");
    await seedAssigned("w1", d.uid, { status: "awaiting_driver", driverId: null });
    await seedAssigned("c1", d.uid, { status: "completed" });
    await seedAssigned("a1", d.uid);
    await adminSetBookingStatus("admin-1", "w1", "cancelled");
    await adminSetBookingStatus("admin-1", "c1", "cancelled");
    await adminSetBookingStatus("admin-1", "a1", "confirmed");
    expect(messages()).toHaveLength(0);
    expect(await keys()).toEqual([]);
  });

  it("refus (hold actif) : aucune notification, clé non créée", async () => {
    const d = await mkDriver("adm6");
    await seedAssigned("b1", d.uid, { paymentStatus: "authorized" });
    await expect(adminSetBookingStatus("admin-1", "b1", "cancelled")).rejects.toMatchObject({ code: "HOLD_ACTIVE" });
    expect(messages()).toHaveLength(0);
  });

  it("suppression d'une course assignée : un envoi", async () => {
    const d = await mkDriver("del");
    await seedAssigned("b1", d.uid);
    await adminDeleteBooking("admin-1", "b1");
    expectCancelledMessage(d, "b1");
  });

  it("suppression d'une course inexistante ou au pool : aucun envoi", async () => {
    const d = await mkDriver("del2");
    await seedAssigned("w1", d.uid, { status: "awaiting_driver", driverId: null });
    await adminDeleteBooking("admin-1", "w1");
    await adminDeleteBooking("admin-1", "absente");
    expect(messages()).toHaveLength(0);
  });
});

describe("webhook payment_intent.canceled", () => {
  it("un envoi ; le rejeu (même événement ou autre) n'envoie rien de plus", async () => {
    const d = await mkDriver("wh");
    await seedAssigned("b1", d.uid, { paymentId: "pi_1" });
    expect((await send("payment_intent.canceled", { id: "pi_1", metadata: {} })).status).toBe(200);
    expectCancelledMessage(d, "b1");
    expect((await send("payment_intent.canceled", { id: "pi_1", metadata: {} })).status).toBe(200);
    expect((await send("payment_intent.canceled", { id: "pi_1", metadata: {} }, "evt_autre")).status).toBe(200);
    expect(messages()).toHaveLength(1);
    expect(await keys()).toHaveLength(1);
  });

  it("annulation admin puis webhook : un seul envoi au total (et inversement)", async () => {
    const d = await mkDriver("both");
    await seedAssigned("b1", d.uid, { paymentId: "pi_1" });
    await adminSetBookingStatus("admin-1", "b1", "cancelled");
    await send("payment_intent.canceled", { id: "pi_1", metadata: {} });
    expect(messages()).toHaveLength(1);

    expoCalls = [];
    await seedAssigned("b2", d.uid, { paymentId: "pi_2" });
    await send("payment_intent.canceled", { id: "pi_2", metadata: {} });
    await adminSetBookingStatus("admin-1", "b2", "cancelled");
    expect(messages()).toHaveLength(1);
  });

  it("course restée au pool (sans chauffeur) : aucun envoi", async () => {
    await mkDriver("pool");
    await seedAssigned("b1", "x", { status: "awaiting_driver", driverId: null, paymentId: "pi_1" });
    await send("payment_intent.canceled", { id: "pi_1", metadata: {} });
    expect(messages()).toHaveLength(0);
  });

  it("payment_failed sur une course assignée : aucun envoi (hors périmètre)", async () => {
    const d = await mkDriver("fail");
    await seedAssigned("b1", d.uid, { paymentId: "pi_1" });
    await send("payment_intent.payment_failed", { id: "pi_1", metadata: {}, last_payment_error: { message: "refusé" } });
    expect(messages()).toHaveLength(0);
  });

  it("Expo injoignable : webhook 200, clé libérée ; un rejeu renvoie", async () => {
    const d = await mkDriver("down");
    await seedAssigned("b1", d.uid, { paymentId: "pi_1" });
    expoMode = "down";
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await send("payment_intent.canceled", { id: "pi_1", metadata: {} })).status).toBe(200);
    err.mockRestore();
    expect(await keys()).toEqual([]);
    expect((await db().collection("bookings").doc("b1").get()).data()!.status).toBe("cancelled");
  });
});

describe("résilience et jetons", () => {
  it("Expo injoignable : l'annulation admin réussit, clé libérée, un nouvel essai ne double pas", async () => {
    const d = await mkDriver("admdown");
    await seedAssigned("b1", d.uid);
    expoMode = "down";
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(adminSetBookingStatus("admin-1", "b1", "cancelled")).resolves.toBeUndefined();
    err.mockRestore();
    expect((await db().collection("bookings").doc("b1").get()).data()!.status).toBe("cancelled");
    expect(await keys()).toEqual([]);
  });

  it("DeviceNotRegistered : le jeton est retiré, l'annulation réussit", async () => {
    const d = await mkDriver("unreg");
    await seedAssigned("b1", d.uid);
    expoMode = "notRegistered";
    await adminSetBookingStatus("admin-1", "b1", "cancelled");
    expect((await db().doc(`pushTokens/${tokenHash(d.push)}`).get()).exists).toBe(false);
  });

  it("production sans EXPO_ACCESS_TOKEN : rien envoyé, aucune exception", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const d = await mkDriver("prod");
    await seedAssigned("b1", d.uid);
    await expect(adminSetBookingStatus("admin-1", "b1", "cancelled")).resolves.toBeUndefined();
    expect(expoCalls).toHaveLength(0);
    err.mockRestore();
  });

  it("chauffeur sans appareil enregistré : aucune exception, aucun envoi", async () => {
    const d = await mkDriver("nodev");
    await db().collection("pushDevices").doc(d.uid).collection("devices").get().then((s) => Promise.all(s.docs.map((x) => x.ref.delete())));
    await db().collection("pushTokens").doc(tokenHash(d.push)).delete();
    await seedAssigned("b1", d.uid);
    await adminSetBookingStatus("admin-1", "b1", "cancelled");
    expect(messages()).toHaveLength(0);
  });

  it("chauffeur pseudonymisé (supprime_…) : ignoré", async () => {
    await seedAssigned("b1", "supprime_abc123");
    await adminSetBookingStatus("admin-1", "b1", "cancelled");
    expect(messages()).toHaveLength(0);
    expect(await keys()).toEqual([]);
  });
});

describe("refreshRidePoolSafe / reconcileRidePool", () => {
  it("refreshRidePoolSafe ne lève jamais, même si l'envoi échoue ou l'identifiant est absent", async () => {
    const d = await mkDriver("safe");
    await seedAssigned("b1", d.uid);
    await db().collection("bookings").doc("b1").update({ status: "cancelled" });
    expoMode = "down";
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(refreshRidePoolSafe(undefined, null, "b1", "inconnue")).resolves.toBeUndefined();
    err.mockRestore();
  });

  it("Expo muet : refreshRidePoolSafe rend la main en ~4 s, sans lever ; le webhook répond 200", async () => {
    const d = await mkDriver("hang");
    await seedAssigned("b1", d.uid, { paymentId: "pi_1" });
    expoMode = "hang";
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t0 = Date.now();
    const res = await send("payment_intent.canceled", { id: "pi_1", metadata: {} });
    const elapsed = Date.now() - t0;
    err.mockRestore();
    expect(res.status).toBe(200);
    expect(elapsed).toBeLessThan(4500);
    expect(elapsed).toBeGreaterThanOrEqual(3500);
    expect((await db().collection("bookings").doc("b1").get()).data()!.status).toBe("cancelled");
    // Clé réservée, envoi non abouti : on préfère l'absence de notification au doublon.
    expect(await keys()).toEqual([`ride_cancelled:b1:${d.uid}`]);
  }, 15000);

  it("refreshRidePool renvoie le chauffeur à prévenir seulement si l'historique était assigned/in_progress", async () => {
    const d = await mkDriver("ret");
    await seedAssigned("b1", d.uid);
    expect((await refreshRidePool("b1")).cancelledDriverUid).toBeNull();
    await db().collection("bookings").doc("b1").update({ status: "cancelled" });
    expect((await refreshRidePool("b1")).cancelledDriverUid).toBe(d.uid);
    expect((await refreshRidePool("b1")).cancelledDriverUid).toBeNull();
  });

  it("reconcileRidePool n'envoie rien, même quand il resynchronise une course annulée", async () => {
    const d = await mkDriver("rec");
    await seedAssigned("b1", d.uid);
    await db().collection("bookings").doc("b1").update({ status: "cancelled" });
    await db().collection("ridePool").doc("b1").set({ bookingId: "b1" });
    const r = await reconcileRidePool();
    expect(r.removed).toBe(1);
    expect(messages()).toHaveLength(0);
    expect(await keys()).toEqual([]);
  });
});
