// Lot M4d (SENSIBLE) — QA hostile du parcours appli -> Stripe -> serveur : montants jamais lus du client,
// propriété des commandes, finalize + webhook simultanés, clé Stripe de production hors production.
// Stripe (clés d'idempotence respectées) et Resend simulés ; émulateurs demo-izymoto.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stripeMock = vi.hoisted(() => ({
  customers: { create: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), capture: vi.fn() },
  setupIntents: { create: vi.fn(), retrieve: vi.fn() },
  ephemeralKeys: { create: vi.fn() },
  webhooks: { constructEvent: vi.fn() },
}));
const emailSend = vi.hoisted(() => vi.fn());
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("resend", () => ({ Resend: class { emails = { send: emailSend }; } }));

import { POST as quoteRoute } from "@/app/api/client/quote/route";
import { POST as orderRoute } from "@/app/api/client/orders/route";
import { POST as finalizeRoute } from "@/app/api/client/orders/[id]/finalize/route";
import { POST as webhookRoute } from "@/app/api/webhooks/stripe/route";
import { resetMapsCachesForTests } from "@/lib/client/mapsCache";
import { resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { futureParisDate, jsonRequest, resetEmulators } from "./helpers";
import { db, installGoogleMock, mkClient, PLACES, POLY, type TestClient } from "./client-helpers";
import { installStripeFake } from "./client-hostile-helpers";

let fake: ReturnType<typeof installStripeFake>;
let google: ReturnType<typeof installGoogleMock> | null = null;
const SAVED_ENV = { sk: process.env.STRIPE_SECRET_KEY, vercel: process.env.VERCEL_ENV };

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  resetMapsCachesForTests();
  vi.clearAllMocks();
  fake = installStripeFake(stripeMock);
  stripeMock.paymentIntents.capture.mockResolvedValue({ status: "succeeded" });
  emailSend.mockResolvedValue({ data: { id: "m" }, error: null });
  delete process.env.GOOGLE_ROUTES_API_KEY;
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "cle-maps-factice";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  google = installGoogleMock(() => new Response(JSON.stringify({ routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters: 20000, duration: "1200s" }] }), { status: 200 }));
});
afterEach(() => {
  google?.restore();
  google = null;
  delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
  for (const [k, v] of [["STRIPE_SECRET_KEY", SAVED_ENV.sk], ["VERCEL_ENV", SAVED_ENV.vercel]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const call = (route: any, c: TestClient | null, body?: unknown, params?: any, path = "/api/client/x") =>
  route(jsonRequest(path, { token: c?.token, body }), params ? { params } : undefined);
const day = futureParisDate([1, 2, 3, 4], "14:00", 1);
async function ordered(c: TestClient, extra: Record<string, unknown> = {}) {
  const qr = await call(quoteRoute, c, { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: day } });
  expect(qr.status).toBe(200);
  const q = await qr.json();
  const res = await call(orderRoute, c, { quoteId: q.quoteId, expectedTotalCents: q.price.totalCents, ...extra });
  expect(res.status).toBe(200);
  return { q, o: await res.json() };
}
const bookings = async () => (await db().collection("bookings").get()).size;
const sendWebhook = async (obj: Record<string, unknown>, type = "payment_intent.amount_capturable_updated") => {
  stripeMock.webhooks.constructEvent.mockReturnValue({ id: `evt_${Math.random().toString(36).slice(2)}`, type, data: { object: { metadata: {}, ...obj } } });
  return webhookRoute(new Request("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": "s" }, body: "{}" }));
};
const piEvent = (o: any, over: Record<string, unknown> = {}) => ({ ...fake.store[o.paymentIntentId], ...over });

describe("M4d : montants et identifiants fournis par l'appli, ignorés", () => {
  it("commande : customer, intention, devise, statut, capture et montants injectés dans le corps n'atteignent jamais Stripe", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c, {
      amount: 1, totalCents: 1, price: 1, prix: 1, currency: "usd", customer: "cus_evil", customerId: "cus_evil", paymentIntentId: "pi_evil", setupIntentId: "seti_evil",
      userId: "uid_evil", uid: "uid_evil", capture_method: "automatic", metadata: { userId: "uid_evil", totalAmountCents: "1" }, source: "site", status: "paid", intentType: "setup",
    });
    expect(stripeMock.paymentIntents.create).toHaveBeenCalledTimes(1);
    const [params, opts] = stripeMock.paymentIntents.create.mock.calls[0];
    expect(params).toMatchObject({ amount: 7600, currency: "eur", capture_method: "manual", metadata: { userId: c.uid, source: "client_app", totalAmountCents: "7600" } });
    expect(params.customer).toMatch(/^cus_h\d+$/);
    expect(params.customer).not.toBe("cus_evil");
    expect(JSON.stringify(params)).not.toMatch(/evil|"usd"/);
    expect(opts.idempotencyKey).toMatch(/^client-order-pi-/);
    expect(stripeMock.setupIntents.create).not.toHaveBeenCalled();
    expect(o).toMatchObject({ intentType: "payment", totalCents: 7600, currency: "EUR" });
    expect(o.customerId).not.toBe("cus_evil");
    expect(o.paymentIntentId).not.toBe("pi_evil");
  });

  it("commande : prix affiché absurde (NaN texte, null, tableau, objet, 1e308, -0, 0) -> jamais de PaymentIntent au mauvais montant", async () => {
    const c = await mkClient("c");
    const q = await (await call(quoteRoute, c, { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: day } })).json();
    for (const expected of ["NaN", [7600], { v: 7600 }, true]) {
      const r = await call(orderRoute, c, { quoteId: q.quoteId, expectedTotalCents: expected });
      expect(r.status, JSON.stringify(expected)).toBe(400);
    }
    for (const expected of [1e308, -0, 0, -7600, 7599, 7601]) {
      const r = await call(orderRoute, c, { quoteId: q.quoteId, expectedTotalCents: expected });
      expect(r.status, String(expected)).toBe(409);
      expect((await r.json()).code).toBe("price_changed");
    }
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();
    expect(await bookings()).toBe(0);
  });

  it("finalize : corps, paramètres d'URL et en-têtes injectés (montant, intention, compte, statut) ignorés ; la réservation porte le prix du serveur et le compte du jeton", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const res = await finalizeRoute(
      new Request(`http://localhost/api/client/orders/${o.orderId}/finalize?paymentIntentId=pi_evil&amount=1&userId=evil`, {
        method: "POST",
        headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json", "x-uid": "evil", "x-forwarded-user": "evil" },
        body: JSON.stringify({ amount: 1, totalCents: 1, prix: 1, paymentIntentId: "pi_evil", userId: "evil", uid: "evil", status: "completed", paymentStatus: "captured", driverId: "d1", orderId: "autre" }),
      }),
      { params: { id: o.orderId } }
    );
    expect(res.status).toBe(200);
    const b = (await db().collection("bookings").doc(`card_${o.paymentIntentId}`).get()).data()!;
    expect(b).toMatchObject({ userId: c.uid, prix: 76, amountAuthorized: 76, status: "awaiting_driver", paymentStatus: "authorized", paymentId: o.paymentIntentId, isPaid: false });
    expect(b.driverId).toBeUndefined();
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalledWith("pi_evil");
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
    expect(await bookings()).toBe(1);
  });
});

describe("M4d : propriété et état du paiement à la finalisation", () => {
  it("finalize de la commande d'un autre compte, même autorisée : 404 order_not_found, rien créé, la commande du propriétaire reste finalisable", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const { o } = await ordered(a);
    fake.authorize(o.paymentIntentId);
    for (let i = 0; i < 3; i++) {
      const r = await call(finalizeRoute, b, undefined, { id: o.orderId });
      expect(r.status).toBe(404);
      expect((await r.json()).code).toBe("order_not_found");
    }
    expect(await bookings()).toBe(0);
    expect((await db().collection("paymentClaims").get()).size).toBe(0);
    expect(emailSend).not.toHaveBeenCalled();
    const mine = await call(finalizeRoute, a, undefined, { id: o.orderId });
    expect(mine.status).toBe(200);
    expect((await db().collection("bookings").doc(`card_${o.paymentIntentId}`).get()).data()?.userId).toBe(a.uid);
  });

  it("finalize sans jeton ou avec un jeton invalide : 401, aucun effet", async () => {
    const a = await mkClient("a");
    const { o } = await ordered(a);
    fake.authorize(o.paymentIntentId);
    expect((await call(finalizeRoute, null, undefined, { id: o.orderId })).status).toBe(401);
    expect((await finalizeRoute(jsonRequest("/x", { token: "pas-un-jeton" }), { params: { id: o.orderId } })).status).toBe(401);
    expect(await bookings()).toBe(0);
  });

  it("finalize d'une intention non autorisée (annulée, en cours, en attente de moyen de paiement, en capture) : jamais de réservation ni de verrou", async () => {
    for (const status of ["requires_payment_method", "requires_confirmation", "requires_action", "processing", "canceled", "succeeded"]) {
      const c = await mkClient("c" + status);
      const { o } = await ordered(c);
      fake.store[o.paymentIntentId].status = status;
      const r = await call(finalizeRoute, c, undefined, { id: o.orderId });
      expect(r.status, status).toBe(409);
      expect((await r.json()).code, status).toBe("payment_not_authorized");
    }
    expect(await bookings()).toBe(0);
    expect((await db().collection("ridePool").get()).size).toBe(0);
    expect(emailSend).not.toHaveBeenCalled();
  });

  it("l'état d'une intention n'est jamais lu depuis l'appli : un finalize qui prétend « succeeded » dans son corps n'autorise rien", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    const r = await call(finalizeRoute, c, { status: "requires_capture", paymentStatus: "authorized", stripeStatus: "requires_capture", amount_capturable: 7600 }, { id: o.orderId });
    expect(r.status).toBe(409);
    expect(await bookings()).toBe(0);
  });

  it("montant de l'intention réduit côté Stripe après coup (7600 -> 100) : finalize refuse (order_inconsistent), pas de réservation", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    fake.store[o.paymentIntentId].amount = 100;
    const r = await call(finalizeRoute, c, undefined, { id: o.orderId });
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("order_inconsistent");
    expect(await bookings()).toBe(0);
  });
});

describe("M4d : finalize et webhook simultanés", () => {
  it("deux finalize + le webhook amount_capturable_updated en même temps : une seule réservation, une seule entrée au pool, un seul e-mail", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const rs = await Promise.all([
      call(finalizeRoute, c, undefined, { id: o.orderId }),
      sendWebhook(piEvent(o)),
      call(finalizeRoute, c, undefined, { id: o.orderId }),
      sendWebhook(piEvent(o)),
    ]);
    // 200 (fait), 409 in_progress (finalize concurrent) ou 500 (webhook : Stripe retentera).
    for (const r of rs) expect([200, 409, 500]).toContain(r.status);
    expect(rs.some((r) => r.status === 200)).toBe(true);
    // Rejeux : plus aucun effet supplémentaire.
    for (let i = 0; i < 2; i++) {
      expect([200, 500]).toContain((await sendWebhook(piEvent(o))).status);
      expect([200, 409]).toContain((await call(finalizeRoute, c, undefined, { id: o.orderId })).status);
    }
    const final = await call(finalizeRoute, c, undefined, { id: o.orderId });
    expect(final.status).toBe(200);
    expect(await bookings()).toBe(1);
    expect((await db().collection("ridePool").get()).size).toBe(1);
    const b = (await db().collection("bookings").doc(`card_${o.paymentIntentId}`).get()).data()!;
    expect(b).toMatchObject({ userId: c.uid, prix: 76, status: "awaiting_driver", serverFinalized: true });
    expect((await final.json()).reservationId).toBe(b.reservationId);
    expect((await db().collection("paymentClaims").doc(o.paymentIntentId).get()).data()?.state).toBe("done");
    expect(emailSend).toHaveBeenCalledTimes(1);
  });

  it("webhook seul (appli fermée) puis finalize : même réservation, aucun doublon", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    expect((await sendWebhook(piEvent(o))).status).toBe(200);
    expect(await bookings()).toBe(1);
    const first = (await db().collection("bookings").get()).docs[0]!.data();
    const f = await call(finalizeRoute, c, undefined, { id: o.orderId });
    expect(f.status).toBe(200);
    expect((await f.json()).reservationId).toBe(first.reservationId);
    expect(await bookings()).toBe(1);
    expect(emailSend).toHaveBeenCalledTimes(1);
  });

  it("webhook : métadonnées forgées (autre compte, autre devis, intention étrangère, montant, statut, source) -> aucune réservation", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const { o: oa } = await ordered(a);
    const { o: ob } = await ordered(b);
    fake.authorize(oa.paymentIntentId);
    fake.authorize(ob.paymentIntentId);
    const evil = (over: Record<string, unknown>, meta: Record<string, unknown> = {}) => piEvent(oa, { ...over, metadata: { ...fake.store[oa.paymentIntentId].metadata, ...meta } });
    const forged = [
      evil({}, { userId: b.uid }), // le compte B se prétend propriétaire du devis de A
      evil({}, { quoteId: ob.orderId }), // devis de B avec l'intention de A
      evil({}, { quoteId: "pas-un-devis" }),
      evil({}, { userId: "" }),
      evil({}, { userId: undefined }),
      evil({ amount: 100 }),
      evil({ status: "requires_payment_method" }),
      evil({ status: "canceled" }),
      evil({ id: "pi_autre" }),
      evil({ id: "../../x" }),
    ];
    for (const ev of forged) {
      const r = await sendWebhook(ev);
      expect([200, 500]).toContain(r.status);
    }
    expect(await bookings()).toBe(0);
    expect((await db().collection("paymentClaims").get()).size).toBe(0);
    expect((await db().collection("ridePool").get()).size).toBe(0);
    // Témoin : le véritable événement crée la réservation de A, et seulement la sienne.
    expect((await sendWebhook(piEvent(oa))).status).toBe(200);
    const docs = (await db().collection("bookings").get()).docs;
    expect(docs.map((d) => d.id)).toEqual([`card_${oa.paymentIntentId}`]);
    expect(docs[0]!.data().userId).toBe(a.uid);
  });

  it("webhook : intention du site (source ≠ client_app) ou d'un intent sans devis ne crée jamais de réservation côté appli", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    for (const source of ["site", "", "CLIENT_APP", undefined]) {
      await sendWebhook(piEvent(o, { metadata: { ...fake.store[o.paymentIntentId].metadata, source } }));
    }
    expect(await bookings()).toBe(0);
  });

  it("webhook payment_intent.canceled puis finalize : jamais de réservation pour une intention annulée", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    fake.store[o.paymentIntentId].status = "canceled";
    await sendWebhook(piEvent(o), "payment_intent.canceled");
    expect((await call(finalizeRoute, c, undefined, { id: o.orderId })).status).toBe(409);
    expect(await bookings()).toBe(0);
  });
});

describe("M4d : clé Stripe de production hors production", () => {
  it("sk_live_ hors production : commande, finalize et devis refusés (503 payment_unavailable) avant toute lecture du jeton, aucun appel Stripe", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    vi.clearAllMocks();
    process.env.STRIPE_SECRET_KEY = "sk_live_fake_for_test";
    for (const env of [undefined, "preview", "development", "Production", "prod"]) {
      if (env === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = env;
      for (const [route, body, params] of [[orderRoute, { quoteId: o.orderId }, undefined], [finalizeRoute, undefined, { id: o.orderId }], [quoteRoute, {}, undefined]] as const) {
        for (const tok of [c, null]) {
          const r = await call(route, tok, body, params);
          expect(r.status, `${String(env)}`).toBe(503);
          expect((await r.json()).code).toBe("payment_unavailable");
        }
      }
    }
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
    expect(await bookings()).toBe(0);
  });

  it("sk_live_ hors production : le webhook ignore les intentions de l'appli (aucune réservation) ; en production le même événement crée la réservation", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    process.env.STRIPE_SECRET_KEY = "sk_live_fake_for_test";
    process.env.VERCEL_ENV = "preview";
    expect((await sendWebhook(piEvent(o))).status).toBe(200);
    expect(await bookings()).toBe(0);
    process.env.VERCEL_ENV = "production";
    expect((await sendWebhook(piEvent(o))).status).toBe(200);
    expect(await bookings()).toBe(1);
  });

  it("sk_test_ (et clé absente) hors production : aucun blocage", async () => {
    const c = await mkClient("c");
    process.env.STRIPE_SECRET_KEY = "sk_test_fake_for_test";
    process.env.VERCEL_ENV = "preview";
    await ordered(c);
    delete process.env.STRIPE_SECRET_KEY;
    await ordered(c);
  });
});

describe("M4d : carte enregistrée (setup) confirmée sans finalize (appli tuée pendant le 3-D Secure)", () => {
  const farDay = futureParisDate([1, 2, 3, 4], "14:00", 12);
  async function orderedSetup(c: TestClient) {
    const q = await (await call(quoteRoute, c, { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: farDay } })).json();
    const res = await call(orderRoute, c, { quoteId: q.quoteId, expectedTotalCents: q.price.totalCents });
    expect(res.status).toBe(200);
    const o = await res.json();
    expect(o.intentType).toBe("setup");
    return o;
  }
  const seti = (o: any, over: Record<string, unknown> = {}) => ({ ...fake.store[o.setupIntentId], ...over });
  const setupWebhook = (obj: Record<string, unknown>) => sendWebhook(obj, "setup_intent.succeeded");

  it("webhook seul : une réservation à carte enregistrée ; rejoué ou suivi de finalize : aucun doublon, un seul e-mail", async () => {
    const c = await mkClient("c");
    const o = await orderedSetup(c);
    fake.store[o.setupIntentId].status = "succeeded";
    expect((await setupWebhook(seti(o))).status).toBe(200);
    expect(await bookings()).toBe(1);
    const first = (await db().collection("bookings").doc(`deferred_${o.setupIntentId}`).get()).data()!;
    expect(first).toMatchObject({ paymentStatus: "card_saved", deferredHold: true, userId: c.uid, status: "awaiting_driver", source: "client_app" });
    expect((await setupWebhook(seti(o))).status).toBe(200);
    const f = await call(finalizeRoute, c, undefined, { id: o.orderId });
    expect(f.status).toBe(200);
    expect((await f.json()).reservationId).toBe(first.reservationId);
    expect(await bookings()).toBe(1);
    expect(emailSend).toHaveBeenCalledTimes(1);
  });

  it("webhook et finalize simultanés : une seule réservation", async () => {
    const c = await mkClient("c");
    const o = await orderedSetup(c);
    fake.store[o.setupIntentId].status = "succeeded";
    const rs = await Promise.all([setupWebhook(seti(o)), call(finalizeRoute, c, undefined, { id: o.orderId }), setupWebhook(seti(o))]);
    for (const r of rs) expect([200, 409, 500]).toContain(r.status);
    await call(finalizeRoute, c, undefined, { id: o.orderId });
    expect(await bookings()).toBe(1);
  });

  it("métadonnées forgées, statut non abouti, source du site, intention étrangère : aucune réservation", async () => {
    const c = await mkClient("c");
    const other = await mkClient("d");
    const o = await orderedSetup(c);
    fake.store[o.setupIntentId].status = "succeeded";
    const base = seti(o);
    const forged = [
      { ...base, status: "requires_action" },
      { ...base, metadata: { ...base.metadata, source: "site" } },
      { ...base, metadata: { ...base.metadata, userId: other.uid } },
      { ...base, metadata: { ...base.metadata, quoteId: "not-a-uuid" } },
      { ...base, metadata: { ...base.metadata, quoteId: "2f6c1d0e-1111-4222-8333-444455556666" } },
      { ...base, id: "seti_evil" },
      { ...base, metadata: {} },
    ];
    for (const obj of forged) expect((await setupWebhook(obj)).status).toBe(200);
    expect(await bookings()).toBe(0);
  });

  it("intention de paiement (non setup) présentée comme setup_intent.succeeded : aucune réservation", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    expect((await setupWebhook(piEvent(o))).status).toBe(200);
    expect(await bookings()).toBe(0);
  });

  it("setup_intent.succeeded du site (sans source client_app) : ignoré", async () => {
    expect((await setupWebhook({ id: "seti_site1", status: "succeeded", metadata: { userId: "u", quoteId: "q" } })).status).toBe(200);
    expect(await bookings()).toBe(0);
  });

  it("sk_live_ hors production : ignoré ; en production : réservation créée", async () => {
    const c = await mkClient("c");
    const o = await orderedSetup(c);
    fake.store[o.setupIntentId].status = "succeeded";
    process.env.STRIPE_SECRET_KEY = "sk_live_fake_for_test";
    process.env.VERCEL_ENV = "preview";
    expect((await setupWebhook(seti(o))).status).toBe(200);
    expect(await bookings()).toBe(0);
    process.env.VERCEL_ENV = "production";
    expect((await setupWebhook(seti(o))).status).toBe(200);
    expect(await bookings()).toBe(1);
  });

  it("Stripe indisponible pendant la finalisation : le webhook répond 500 (Stripe retentera), puis la réservation est créée au rejeu", async () => {
    const c = await mkClient("c");
    const o = await orderedSetup(c);
    fake.store[o.setupIntentId].status = "succeeded";
    stripeMock.setupIntents.retrieve.mockRejectedValueOnce(new Error("réseau"));
    expect((await setupWebhook(seti(o))).status).toBe(500);
    expect(await bookings()).toBe(0);
    expect((await setupWebhook(seti(o))).status).toBe(200);
    expect(await bookings()).toBe(1);
  });
});
