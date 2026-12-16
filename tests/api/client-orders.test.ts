// Lot M4a (SENSIBLE) : commande depuis l'appli Client (prix recalculé, empreinte Stripe, finalisation).
// Stripe et Resend simulés ; émulateurs Firestore/Auth demo-izymoto.
import { beforeEach, describe, expect, it, vi } from "vitest";

const stripeMock = vi.hoisted(() => ({
  customers: { create: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), capture: vi.fn() },
  setupIntents: { create: vi.fn(), retrieve: vi.fn() },
  ephemeralKeys: { create: vi.fn() },
}));
const emailSend = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("resend", () => ({ Resend: class { emails = { send: emailSend }; } }));

import { POST as quoteRoute } from "@/app/api/client/quote/route";
import { POST as orderRoute } from "@/app/api/client/orders/route";
import { POST as finalizeRoute } from "@/app/api/client/orders/[id]/finalize/route";
import { resetMapsCachesForTests } from "@/lib/client/mapsCache";
import { resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { futureParisDate, jsonRequest, resetEmulators } from "./helpers";
import { db, mkClient, PLACES, seedDriver, type TestClient } from "./client-helpers";

let seq = 0;
let piStore: Record<string, any>;

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  resetMapsCachesForTests();
  vi.clearAllMocks();
  piStore = {};
  process.env.GOOGLE_ROUTES_API_KEY = "";
  delete process.env.GOOGLE_ROUTES_API_KEY;
  stripeMock.customers.create.mockImplementation(async () => ({ id: `cus_${++seq}` }));
  stripeMock.paymentIntents.create.mockImplementation(async (p: any) => {
    const id = `pi_t${++seq}`;
    piStore[id] = { id, amount: p.amount, metadata: p.metadata, status: "requires_payment_method", client_secret: `${id}_secret_x`, created: Math.floor(Date.now() / 1000) };
    return piStore[id];
  });
  stripeMock.paymentIntents.retrieve.mockImplementation(async (id: string) => piStore[id]);
  stripeMock.paymentIntents.cancel.mockImplementation(async (id: string) => ((piStore[id].status = "canceled"), piStore[id]));
  stripeMock.setupIntents.create.mockImplementation(async (p: any) => {
    const id = `seti_t${++seq}`;
    piStore[id] = { id, metadata: p.metadata, status: "requires_payment_method", client_secret: `${id}_secret_x`, created: Math.floor(Date.now() / 1000) };
    return piStore[id];
  });
  stripeMock.setupIntents.retrieve.mockImplementation(async (id: string) => piStore[id]);
  stripeMock.ephemeralKeys.create.mockResolvedValue({ secret: "ek_test_1" });
  emailSend.mockResolvedValue({ data: { id: "m" }, error: null });
});

const post = (route: any, c: TestClient | null, body?: unknown, params?: any) =>
  route(jsonRequest("/api/client/x", { token: c?.token, body }), params ? { params } : undefined);
const day = futureParisDate([1, 2, 3, 4], "14:00", 1);
const farDay = futureParisDate([1, 2, 3, 4], "14:00", 12);
const quoteBody = (when: any = { mode: "later", at: day }, over: any = {}) => ({ depart: PLACES.rivoli, arrivee: PLACES.orly, when, ...over });
async function mkQuote(c: TestClient, when?: any) {
  const res = await post(quoteRoute, c, quoteBody(when));
  expect(res.status).toBe(200);
  return res.json();
}
const authorize = (id: string) => (piStore[id].status = "requires_capture");

describe("POST /api/client/orders", () => {
  it("empreinte comme le site : capture manuelle, Customer du compte, carte réutilisable, prix serveur", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c);
    const res = await post(orderRoute, c, { quoteId: q.quoteId, note: "Interphone 3B", luggage: 1, amount: 1, amountCents: 1, totalCents: 1, prix: 0.5 });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j).toMatchObject({ orderId: q.quoteId, intentType: "payment", totalCents: 7600, currency: "EUR", ephemeralKeySecret: "ek_test_1", holdScheduledFor: null });
    expect(j.clientSecret).toMatch(/_secret_/);
    const args = stripeMock.paymentIntents.create.mock.calls[0][0];
    expect(args).toMatchObject({ amount: 7600, currency: "eur", capture_method: "manual", setup_future_usage: "off_session", customer: j.customerId });
    expect(args.metadata).toMatchObject({ userId: c.uid, source: "client_app", paymentMode: "card" });
    expect(stripeMock.paymentIntents.create.mock.calls[0][1].idempotencyKey).toContain(q.quoteId);
    // Identifiant Stripe du client gardé côté serveur seulement.
    expect((await db().collection("stripeCustomers").doc(c.uid).get()).data()?.customerId).toBe(j.customerId);
    // Aucune réservation avant la finalisation.
    expect((await db().collection("bookings").get()).size).toBe(0);
    expect((await db().collection("ridePool").get()).size).toBe(0);
  });
  it("rappel avec le même devis : mêmes paramètres, un seul PaymentIntent", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c);
    const a = await (await post(orderRoute, c, { quoteId: q.quoteId })).json();
    const b = await (await post(orderRoute, c, { quoteId: q.quoteId })).json();
    expect(b.clientSecret).toBe(a.clientSecret);
    expect(stripeMock.paymentIntents.create).toHaveBeenCalledTimes(1);
  });
  it("devis d'un autre compte ou inconnu -> 404 quote_not_found", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const q = await mkQuote(a);
    for (const id of [q.quoteId, "11111111-1111-1111-1111-111111111111"]) {
      const res = await post(orderRoute, b, { quoteId: id });
      expect(res.status).toBe(404);
      expect((await res.json()).code).toBe("quote_not_found");
    }
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();
  });
  it("devis expiré -> 409 quote_expired", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c);
    await db().collection("clientQuotes").doc(q.quoteId).update({ expiresAt: new Date(Date.now() - 1000) });
    const res = await post(orderRoute, c, { quoteId: q.quoteId });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("quote_expired");
  });
  it("configuration modifiée entre le devis et la commande -> 409 price_changed avec le nouveau prix", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c, { mode: "now" });
    await db().collection("settings").doc("pricing").set({ priority: { amountCents: 5000, enabled: true } });
    resetPricingConfigCache();
    const res = await post(orderRoute, c, { quoteId: q.quoteId });
    expect(res.status).toBe(409);
    const j = await res.json();
    expect(j.code).toBe("price_changed");
    expect(j.newTotalCents).toBe(q.price.totalCents + 3000);
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();
  });
  it("prix affiché différent du prix serveur -> 409 price_changed", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c);
    const res = await post(orderRoute, c, { quoteId: q.quoteId, expectedTotalCents: 5000 });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("price_changed");
  });
  it("sans téléphone -> 400 phone_required ; entrées invalides -> 400", async () => {
    const c = await mkClient("c", { phoneNumber: "" });
    const q = await mkQuote(c);
    expect((await (await post(orderRoute, c, { quoteId: q.quoteId })).json()).code).toBe("phone_required");
    const d = await mkClient("d");
    const q2 = await mkQuote(d);
    for (const b of [{}, { quoteId: 3 }, { quoteId: q2.quoteId, note: "x".repeat(501) }, { quoteId: q2.quoteId, luggage: 99 }, { quoteId: q2.quoteId, expectedTotalCents: "a" }]) {
      expect((await post(orderRoute, d, b)).status, JSON.stringify(b)).toBe(400);
    }
  });
  it("devis de type « devis nécessaire » : pas de quoteId, donc aucune commande possible", async () => {
    const c = await mkClient("c");
    const q = await (await post(quoteRoute, c, quoteBody(undefined, { service: "mise_a_disposition" }))).json();
    expect(q.quoteId).toBeNull();
    expect((await post(orderRoute, c, { quoteId: q.quoteId })).status).toBe(400);
  });
  it("sans jeton -> 401 ; chauffeur actif -> 403 not_client", async () => {
    expect((await post(orderRoute, null, {})).status).toBe(401);
    const d = await mkClient("drv");
    await seedDriver(d.uid);
    expect((await post(orderRoute, d, { quoteId: "11111111-1111-1111-1111-111111111111" })).status).toBe(403);
    expect((await post(finalizeRoute, d, undefined, { id: "11111111-1111-1111-1111-111111111111" })).status).toBe(403);
  });
  it("départ ≥ 5 jours : SetupIntent (carte enregistrée), empreinte posée plus tard", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c, { mode: "later", at: farDay });
    const j = await (await post(orderRoute, c, { quoteId: q.quoteId })).json();
    expect(j).toMatchObject({ intentType: "setup", totalCents: q.price.totalCents });
    expect(j.setupIntentId).toMatch(/^seti_/);
    expect(j.holdScheduledFor).toBeTruthy();
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();
  });
});

describe("POST /api/client/orders/{id}/finalize", () => {
  async function ordered(c: TestClient, when?: any) {
    const q = await mkQuote(c, when);
    const o = await (await post(orderRoute, c, { quoteId: q.quoteId, note: "Bagage cabine", luggage: 2 })).json();
    return { q, o };
  }
  it("paiement non confirmé : 409 payment_not_authorized, aucune réservation, rien aux chauffeurs, rien envoyé", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    const res = await post(finalizeRoute, c, undefined, { id: o.orderId });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "payment_not_authorized", stripeStatus: "requires_payment_method" });
    expect((await db().collection("bookings").get()).size).toBe(0);
    expect((await db().collection("ridePool").get()).size).toBe(0);
    expect(emailSend).not.toHaveBeenCalled();
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
  });
  it("paiement autorisé : réservation comme le site, pool, e-mail une seule fois, idempotent", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    authorize(o.paymentIntentId);
    const res = await post(finalizeRoute, c, undefined, { id: o.orderId });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j).toMatchObject({ bookingId: `card_${o.paymentIntentId}`, status: "searching", paymentStatus: "authorized" });
    expect(j.reservationId).toMatch(/^CMD-/);
    const b = (await db().collection("bookings").doc(j.bookingId).get()).data()!;
    expect(b).toMatchObject({
      userId: c.uid, status: "awaiting_driver", paymentStatus: "authorized", paymentMethod: "card", paymentId: o.paymentIntentId,
      prix: 76, amountAuthorized: 76, serverFinalized: true, accountType: "registered", isPaid: false, source: "client_app",
      depart: PLACES.rivoli.address, arrivee: PLACES.orly.address, notes: "Bagage cabine", luggage: 2, email: c.email, phone: "+33612345678",
    });
    expect(b.reservationDate.toDate().toISOString()).toBe(new Date(q0(o)).toISOString());
    expect((await db().collection("ridePool").doc(j.bookingId).get()).exists).toBe(true);
    expect((await db().collection("paymentClaims").doc(o.paymentIntentId).get()).data()?.state).toBe("done");
    expect(emailSend).toHaveBeenCalledTimes(1);
    expect(emailSend.mock.calls[0][0].to).toEqual([c.email]);
    expect(emailSend.mock.calls[0][0].html).toContain(j.reservationId);
    // Rejeu : même réservation, pas de second e-mail ni de seconde réservation.
    const again = await post(finalizeRoute, c, undefined, { id: o.orderId });
    expect(again.status).toBe(200);
    expect((await again.json()).bookingId).toBe(j.bookingId);
    expect(emailSend).toHaveBeenCalledTimes(1);
    expect((await db().collection("bookings").get()).size).toBe(1);
  });
  it("échec d'envoi de l'e-mail : la réservation reste ; un rejeu renvoie l'e-mail", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    authorize(o.paymentIntentId);
    emailSend.mockRejectedValueOnce(new Error("resend down"));
    expect((await post(finalizeRoute, c, undefined, { id: o.orderId })).status).toBe(200);
    expect(emailSend).toHaveBeenCalledTimes(1);
    expect((await post(finalizeRoute, c, undefined, { id: o.orderId })).status).toBe(200);
    expect(emailSend).toHaveBeenCalledTimes(2);
    expect((await post(finalizeRoute, c, undefined, { id: o.orderId })).status).toBe(200);
    expect(emailSend).toHaveBeenCalledTimes(2);
  });
  it("requêtes simultanées : une seule réservation", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    authorize(o.paymentIntentId);
    const rs = await Promise.all([1, 2, 3].map(() => post(finalizeRoute, c, undefined, { id: o.orderId })));
    expect(rs.map((r) => r.status).filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    expect(rs.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect((await db().collection("bookings").get()).size).toBe(1);
    expect(emailSend).toHaveBeenCalledTimes(1);
  });
  it("commande d'un autre compte -> 404 order_not_found, aucun effet", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const { o } = await ordered(a);
    authorize(o.paymentIntentId);
    const res = await post(finalizeRoute, b, undefined, { id: o.orderId });
    expect(res.status).toBe(404);
    expect((await db().collection("bookings").get()).size).toBe(0);
  });
  it("montant de l'intention différent du montant serveur -> 409 order_inconsistent, aucune réservation", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    authorize(o.paymentIntentId);
    piStore[o.paymentIntentId].amount = 100;
    const res = await post(finalizeRoute, c, undefined, { id: o.orderId });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("order_inconsistent");
    expect((await db().collection("bookings").get()).size).toBe(0);
  });
  it("hors forfait payable avec un prix ferme (distance routière du serveur)", async () => {
    process.env.GOOGLE_ROUTES_API_KEY = "k";
    const real = globalThis.fetch;
    globalThis.fetch = (async (i: any, init?: any) => {
      const u = typeof i === "string" ? i : i.url ?? i.href;
      if (String(u).startsWith("https://routes.googleapis.com/")) {
        return new Response(JSON.stringify({ routes: [{ polyline: { encodedPolyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@" }, distanceMeters: 20000, duration: "1200s" }] }), { status: 200 });
      }
      return real(i, init);
    }) as typeof fetch;
    try {
      const c = await mkClient("c");
      const q = await (await post(quoteRoute, c, { depart: PLACES.versailles, arrivee: PLACES.nanterre, when: { mode: "later", at: day } })).json();
      expect(q.price.totalCents).toBe(9000);
      const o = await (await post(orderRoute, c, { quoteId: q.quoteId })).json();
      expect(stripeMock.paymentIntents.create.mock.calls[0][0].amount).toBe(9000);
      authorize(o.paymentIntentId);
      const f = await post(finalizeRoute, c, undefined, { id: o.orderId });
      expect(f.status).toBe(200);
      const b = (await db().collection("bookings").doc((await f.json()).bookingId).get()).data()!;
      expect(b).toMatchObject({ prix: 90, distance: 20, duree: 20 });
    } finally {
      globalThis.fetch = real;
      delete process.env.GOOGLE_ROUTES_API_KEY;
    }
  });
  it("départ ≥ 5 jours : réservation à carte enregistrée (empreinte différée), comme le site", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c, { mode: "later", at: farDay });
    expect((await post(finalizeRoute, c, undefined, { id: o.orderId })).status).toBe(409);
    piStore[o.setupIntentId].status = "succeeded";
    const res = await post(finalizeRoute, c, undefined, { id: o.orderId });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.bookingId).toBe(`deferred_${o.setupIntentId}`);
    const b = (await db().collection("bookings").doc(j.bookingId).get()).data()!;
    expect(b).toMatchObject({ paymentStatus: "card_saved", deferredHold: true, setupIntentId: o.setupIntentId, status: "awaiting_driver", userId: c.uid });
    expect(emailSend).toHaveBeenCalledTimes(1);
  });
  it("commande immédiate : départ dans ~15 min, priorité incluse dans le prix de la réservation", async () => {
    const c = await mkClient("c");
    const { q, o } = await ordered(c, { mode: "now" });
    authorize(o.paymentIntentId);
    const f = await (await post(finalizeRoute, c, undefined, { id: o.orderId })).json();
    const b = (await db().collection("bookings").doc(f.bookingId).get()).data()!;
    expect(b.prioriteReservation).toBe(true);
    expect(b.rideKind).toBe("immediate");
    expect(Math.round(b.prix * 100)).toBe(q.price.totalCents);
  });
});

const q0 = (o: any) => {
  const call = stripeMock.paymentIntents.create.mock.calls.find((x: any[]) => x[0].metadata.quoteId === o.orderId);
  return call![0].metadata.reservationDate;
};
