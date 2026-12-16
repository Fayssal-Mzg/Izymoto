// QA M3f : scénarios de bout en bout complémentaires (parcours réels accept / start / release,
// webhook sur course en cours, concurrence admin + webhook, rejeux). Émulateurs ; Expo simulé.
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
import { adminDeleteBooking, adminSetBookingStatus, runRideAction } from "@/lib/rides/actions";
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
type ExpoMode = "ok" | "down" | "notRegistered";
const realFetch = globalThis.fetch;
let expoMode: ExpoMode = "ok";
let expoCalls: Array<{ url: string; body: any }> = [];
function installExpo() {
  vi.stubGlobal("fetch", async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://exp.host/")) return realFetch(input, init);
    expoCalls.push({ url, body: JSON.parse(init.body) });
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


const cancelMsgs = () => messages().filter((m) => m.data?.type === "ride_cancelled");
const toPush = (uid: string, all: Array<{ uid: string; push: string }>) => all.find((d) => d.uid === uid)!.push;

describe("QA M3f : parcours réels", () => {
  it("libérée par A, réacceptée par B, annulée par l'admin : seul B est prévenu", async () => {
    const a = await mkDriver("A");
    const b = await mkDriver("B");
    await seedAssigned("r1", "x", { status: "awaiting_driver", driverId: null, paymentStatus: "authorized", paymentId: "pi_1" });
    await runRideAction(a.uid, "accept", "r1");
    await runRideAction(a.uid, "release", "r1", "imprévu");
    await runRideAction(b.uid, "accept", "r1");
    expoCalls = [];
    await db().collection("bookings").doc("r1").update({ paymentStatus: "pending" }); // permet l'annulation admin
    await adminSetBookingStatus("admin-1", "r1", "cancelled");
    const ms = cancelMsgs();
    expect(ms).toHaveLength(1);
    expect(ms[0].to).toBe(b.push);
    expect(await keys()).toEqual([`ride_cancelled:r1:${b.uid}`]);
  });

  it("libérée par A, réacceptée par B, annulée par le webhook : seul B est prévenu, A jamais", async () => {
    const a = await mkDriver("A");
    const b = await mkDriver("B");
    await seedAssigned("r1", "x", { status: "awaiting_driver", driverId: null, paymentStatus: "authorized", paymentId: "pi_1" });
    await runRideAction(a.uid, "accept", "r1");
    await runRideAction(a.uid, "release", "r1", "imprévu");
    await runRideAction(b.uid, "accept", "r1");
    expoCalls = [];
    expect((await send("payment_intent.canceled", { id: "pi_1", metadata: {} })).status).toBe(200);
    expect(cancelMsgs().map((m) => m.to)).toEqual([b.push]);
    expect(await keys()).toEqual([`ride_cancelled:r1:${b.uid}`]);
    // Rejeu : rien de plus. L'historique de A ne contient plus la course.
    await send("payment_intent.canceled", { id: "pi_1", metadata: {} }, "evt_rejeu");
    expect(cancelMsgs()).toHaveLength(1);
    expect((await db().collection("driverRides").doc(a.uid).collection("rides").doc("r1").get()).exists).toBe(false);
  });

  it("libérée par A puis annulée au pool (webhook) : personne n'est prévenu", async () => {
    const a = await mkDriver("A");
    await seedAssigned("r1", "x", { status: "awaiting_driver", driverId: null, paymentStatus: "authorized", paymentId: "pi_1" });
    await runRideAction(a.uid, "accept", "r1");
    await runRideAction(a.uid, "release", "r1", "imprévu");
    expoCalls = [];
    await send("payment_intent.canceled", { id: "pi_1", metadata: {} });
    expect(cancelMsgs()).toHaveLength(0);
    expect(await keys()).toEqual([]);
  });

  it("course démarrée (in_progress, par le vrai parcours) puis annulée par le webhook : un envoi, rejeu sans effet", async () => {
    const a = await mkDriver("A");
    await seedAssigned("r1", "x", { status: "awaiting_driver", driverId: null, paymentStatus: "authorized", paymentId: "pi_1" });
    await runRideAction(a.uid, "accept", "r1");
    await runRideAction(a.uid, "start", "r1");
    expect((await db().collection("bookings").doc("r1").get()).data()!.status).toBe("in_progress");
    expoCalls = [];
    await send("payment_intent.canceled", { id: "pi_1", metadata: {} });
    expectCancelledMessage(a, "r1");
    await send("payment_intent.canceled", { id: "pi_1", metadata: {} }, "evt_rejeu");
    expect(cancelMsgs()).toHaveLength(1);
  });

  it("course terminée par le chauffeur puis annulée par le webhook : aucun envoi", async () => {
    const a = await mkDriver("A");
    await seedAssigned("r1", "x", { status: "awaiting_driver", driverId: null, paymentStatus: "authorized", paymentId: "pi_1" });
    await runRideAction(a.uid, "accept", "r1");
    await runRideAction(a.uid, "start", "r1");
    await runRideAction(a.uid, "complete", "r1");
    expoCalls = [];
    await send("payment_intent.canceled", { id: "pi_1", metadata: {} });
    expect(cancelMsgs()).toHaveLength(0);
  });

  it("annulation admin et webhook SIMULTANÉS (plusieurs essais) : exactement un envoi, une clé", async () => {
    for (let i = 0; i < 5; i++) {
      expoCalls = [];
      const d = await mkDriver(`conc${i}`);
      const id = `c${i}`;
      await seedAssigned(id, d.uid, { paymentId: `pi_c${i}` });
      const [wh] = await Promise.all([
        send("payment_intent.canceled", { id: `pi_c${i}`, metadata: {} }, `evt_c${i}`),
        adminSetBookingStatus("admin-1", id, "cancelled"),
      ]);
      expect(wh.status).toBe(200);
      expect(cancelMsgs(), `essai ${i}`).toHaveLength(1);
      expect(cancelMsgs()[0].to).toBe(d.push);
      expect((await keys()).filter((k) => k.startsWith(`ride_cancelled:${id}:`))).toEqual([`ride_cancelled:${id}:${d.uid}`]);
    }
  });

  it("deux annulations admin simultanées : un seul envoi", async () => {
    const d = await mkDriver("dbl");
    await seedAssigned("r1", d.uid);
    await Promise.all([adminSetBookingStatus("admin-1", "r1", "cancelled"), adminSetBookingStatus("admin-2", "r1", "cancelled")]);
    expect(cancelMsgs()).toHaveLength(1);
  });

  it("annulation admin simultanée à une suppression : au plus un envoi", async () => {
    const d = await mkDriver("deldbl");
    await seedAssigned("r1", d.uid);
    await Promise.allSettled([adminSetBookingStatus("admin-1", "r1", "cancelled"), adminDeleteBooking("admin-1", "r1")]);
    expect(cancelMsgs()).toHaveLength(1);
  });

  it("suppression d'une course en cours par l'admin : un envoi, contenu sans donnée passager", async () => {
    const d = await mkDriver("delip");
    await seedAssigned("r1", d.uid, { status: "in_progress" });
    await adminDeleteBooking("admin-1", "r1");
    expectCancelledMessage(d, "r1");
  });

  it("deux chauffeurs, deux courses : chacun ne reçoit que la sienne", async () => {
    const a = await mkDriver("A");
    const b = await mkDriver("B");
    await seedAssigned("ra", a.uid, { paymentId: "pi_a" });
    await seedAssigned("rb", b.uid, { paymentId: "pi_b" });
    await send("payment_intent.canceled", { id: "pi_a", metadata: {} });
    expect(cancelMsgs().map((m) => [m.to, m.data.bookingId])).toEqual([[a.push, "ra"]]);
    expect(toPush(b.uid, [a, b])).toBe(b.push);
  });
});
