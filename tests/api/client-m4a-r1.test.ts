// Lot M4a, aller-retour 1 (SENSIBLE) : décisions D-034 et corrections de sécurité.
// Course payée par l'entreprise, finalisation par le webhook, clé Stripe live hors production,
// plafond Google, limites de débit Firestore, téléphone vérifié, numéro du chauffeur.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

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

import { GET as configRoute } from "@/app/api/client/config/route";
import { POST as quoteRoute } from "@/app/api/client/quote/route";
import { POST as orderRoute } from "@/app/api/client/orders/route";
import { POST as finalizeRoute } from "@/app/api/client/orders/[id]/finalize/route";
import { GET as detailRoute } from "@/app/api/client/rides/[id]/route";
import { POST as cancelRoute } from "@/app/api/client/rides/[id]/cancel/route";
import { POST as autocompleteRoute } from "@/app/api/client/places/autocomplete/route";
import { POST as detailsRoute } from "@/app/api/client/places/details/route";
import { POST as noShowRoute } from "@/app/api/rides/no-show/route";
import { POST as webhookRoute } from "@/app/api/webhooks/stripe/route";
import { resetMapsCachesForTests } from "@/lib/client/mapsCache";
import { resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { currentPeriodKey } from "@/lib/wallet/companyServer";
import { futureParisDate, jsonRequest, resetEmulators } from "./helpers";
import { db, installGoogleMock, mkClient, PLACES, routesOk, seedBooking, seedDriver, type TestClient } from "./client-helpers";
import { installStripeFake } from "./client-hostile-helpers";

const MIN = 60_000;
const ts = (ms: number) => Timestamp.fromMillis(ms);
const now = () => Date.now();
let fake: ReturnType<typeof installStripeFake>;
let google: ReturnType<typeof installGoogleMock>;
let googleHandler: Parameters<typeof installGoogleMock>[0];
const day = futureParisDate([1, 2, 3, 4], "14:00", 1);

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  resetMapsCachesForTests();
  vi.clearAllMocks();
  fake = installStripeFake(stripeMock);
  stripeMock.paymentIntents.capture.mockResolvedValue({ status: "succeeded" });
  emailSend.mockResolvedValue({ data: { id: "m" }, error: null });
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "cle-maps-factice";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.VERCEL_ENV;
  googleHandler = () => routesOk();
  google = installGoogleMock((c, i) => googleHandler(c, i));
});
afterEach(() => {
  google.restore();
  delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.VERCEL_ENV;
});

const call = (route: any, c: TestClient | null, body?: unknown, method = "POST", params?: any) =>
  route(jsonRequest("/api/client/x", { token: c?.token, body, method }), params ? { params } : undefined);
const json = async (r: Response) => r.json();
const bk = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;
const webhook = (event: object) => {
  stripeMock.webhooks.constructEvent.mockReturnValue(event);
  return webhookRoute(new Request("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": "s" }, body: "{}" }));
};

async function ordered(c: TestClient) {
  const q = await json(await call(quoteRoute, c, { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: day } }));
  const o = await json(await call(orderRoute, c, { quoteId: q.quoteId }));
  return { q, o };
}

async function assigned(c: TestClient, id: string, over: Record<string, unknown> = {}) {
  await seedDriver("drv1");
  await seedBooking(id, {
    userId: c.uid, driverId: "drv1", status: "assigned", driverAcceptedAt: ts(now() - MIN), rideKind: "immediate",
    reservationDate: ts(now() + 15 * MIN), createdAt: ts(now() - 2 * MIN), ...over,
  });
}

describe("course payée par l'entreprise : annulation et client absent", () => {
  async function company(spent: number) {
    await db().collection("companies").doc("co1").set({ name: "Acme", walletBalanceCents: 1000, memberCount: 1, currency: "EUR" });
    return spent;
  }
  async function member(uid: string, spent: number, period = currentPeriodKey()) {
    await db().collection("companies").doc("co1").collection("members").doc(uid).set({
      uid, status: "active", role: "member", monthlyBudgetCents: 50_000, spentThisPeriodCents: spent, budgetPeriodKey: period,
    });
  }
  const paid = { paymentStatus: "paid_wallet", paymentMethod: "wallet", paidBy: "company", companyId: "co1" };

  it("annulation avec frais : solde entreprise recrédité (prix - frais), budget du membre libéré, portefeuille personnel intact, rejeu sans double crédit", async () => {
    const c = await mkClient("c");
    await company(10_000);
    await member(c.uid, 10_000);
    await db().collection("wallets").doc(c.uid).set({ userId: c.uid, balanceCents: 500, currency: "EUR" });
    await assigned(c, "co_a", { ...paid, actorUid: c.uid, driverAcceptedAt: ts(now() - 8 * MIN), paymentId: null });
    const r = await json(await call(cancelRoute, c, { expectedFeeCents: 1000 }, "POST", { id: "co_a" }));
    expect(r).toMatchObject({ feeCents: 1000, paymentOutcome: "refunded_company" });
    expect((await db().collection("companies").doc("co1").get()).data()!.walletBalanceCents).toBe(1000 + 9000);
    expect((await db().collection("companies").doc("co1").collection("members").doc(c.uid).get()).data()!.spentThisPeriodCents).toBe(1000);
    expect((await db().collection("wallets").doc(c.uid).get()).data()!.balanceCents).toBe(500);
    expect((await db().collection("walletTransactions").where("userId", "==", c.uid).get()).size).toBe(0);
    const ledger = (await db().collection("walletTransactions").doc("cancel_refund_company_co_a").get()).data()!;
    expect(ledger).toMatchObject({ companyId: "co1", type: "refund", amountCents: 9000, bookingId: "co_a" });
    expect(await json(await call(cancelRoute, c, { expectedFeeCents: 1000 }, "POST", { id: "co_a" }))).toMatchObject({ paymentOutcome: "refunded_company" });
    expect((await db().collection("companies").doc("co1").get()).data()!.walletBalanceCents).toBe(10_000);
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
  });
  it("remboursement calculé sur walletAmountCents quand il existe (repli : prix)", async () => {
    const c = await mkClient("c");
    await company(0);
    await member(c.uid, 10_000);
    await assigned(c, "co_w", { ...paid, actorUid: c.uid, paymentId: null, walletAmountCents: 6000, driverAcceptedAt: ts(now() - 8 * MIN) });
    const r = await json(await call(cancelRoute, c, { expectedFeeCents: 1000 }, "POST", { id: "co_w" }));
    expect(r).toMatchObject({ feeCents: 1000, paymentOutcome: "refunded_company" });
    expect((await db().collection("walletTransactions").doc("cancel_refund_company_co_w").get()).data()!.amountCents).toBe(5000);
  });
  it("période de budget différente : le solde est recrédité, le budget du mois courant n'est pas touché", async () => {
    const c = await mkClient("c");
    await company(0);
    await member(c.uid, 3000, "2020-01");
    await assigned(c, "co_b", { ...paid, actorUid: c.uid, paymentId: null });
    await call(cancelRoute, c, {}, "POST", { id: "co_b" });
    expect((await db().collection("companies").doc("co1").get()).data()!.walletBalanceCents).toBe(11_000);
    expect((await db().collection("companies").doc("co1").collection("members").doc(c.uid).get()).data()!.spentThisPeriodCents).toBe(3000);
  });
  it("société introuvable : course annulée mais remboursement en échec -> 502, jamais le portefeuille personnel", async () => {
    const c = await mkClient("c");
    await db().collection("wallets").doc(c.uid).set({ userId: c.uid, balanceCents: 0, currency: "EUR" });
    await assigned(c, "co_c", { ...paid, companyId: "inexistante", paymentId: null });
    const r = await call(cancelRoute, c, {}, "POST", { id: "co_c" });
    expect(r.status).toBe(502);
    expect((await db().collection("wallets").doc(c.uid).get()).data()!.balanceCents).toBe(0);
  });
  it("client absent sur une course d'entreprise : 50 % gardés, le reste recrédité à la société", async () => {
    const c = await mkClient("c");
    const d = await mkClient("drv");
    await company(0);
    await member(c.uid, 10_000);
    await seedDriver(d.uid);
    await seedBooking("co_ns", {
      ...paid, userId: c.uid, actorUid: c.uid, paymentId: null, driverId: d.uid, status: "assigned", prix: 100,
      driverAcceptedAt: ts(now() - 30 * MIN), driverArrivedAt: ts(now() - 11 * MIN), reservationDate: ts(now() - 40 * MIN), departCoords: { lat: 48.8556, lng: 2.3606 },
    });
    await db().collection("rideLocations").doc("co_ns").set({ driverId: d.uid, lat: 48.8557, lng: 2.3607, ts: Timestamp.now() });
    const r = await noShowRoute(jsonRequest("/api/rides/no-show", { token: d.token, body: { bookingId: "co_ns" } }));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ feeCents: 5000, paymentOutcome: "refunded_company" });
    expect((await db().collection("companies").doc("co1").get()).data()!.walletBalanceCents).toBe(1000 + 5000);
  });
});

describe("finalisation par le webhook (appli fermée avant `finalize`)", () => {
  const event = (pi: any, type = "payment_intent.amount_capturable_updated") => ({ id: `evt_${type}_${pi.id}`, type, data: { object: pi } });
  it("amount_capturable_updated d'une intention de l'appli : réservation créée une fois, e-mail une fois, `finalize` ensuite rend la même", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const pi = fake.store[o.paymentIntentId];
    expect((await webhook(event(pi))).status).toBe(200);
    const bookingId = `card_${o.paymentIntentId}`;
    expect(await bk(bookingId)).toMatchObject({ userId: c.uid, source: "client_app", paymentStatus: "authorized", status: "awaiting_driver", serverFinalized: true });
    expect((await db().collection("ridePool").doc(bookingId).get()).exists).toBe(true);
    expect(emailSend).toHaveBeenCalledTimes(1);
    expect((await webhook(event(pi))).status).toBe(200);
    expect((await db().collection("bookings").get()).size).toBe(1);
    const f = await call(finalizeRoute, c, undefined, "POST", { id: o.orderId });
    expect(f.status).toBe(200);
    expect((await f.json()).bookingId).toBe(bookingId);
    expect(emailSend).toHaveBeenCalledTimes(1);
  });
  it("intention non autorisée, montant ou propriétaire différents, devis inconnu : aucune réservation", async () => {
    const c = await mkClient("c");
    const other = await mkClient("o");
    const { o } = await ordered(c);
    const pi = fake.store[o.paymentIntentId];
    await webhook(event(pi)); // requires_payment_method
    fake.authorize(o.paymentIntentId);
    await webhook(event({ ...pi, metadata: { ...pi.metadata, userId: other.uid } }));
    await webhook(event({ ...pi, metadata: { ...pi.metadata, quoteId: "11111111-1111-4111-8111-111111111111" } }));
    await webhook(event({ ...pi, amount: 100 }));
    await webhook(event({ ...pi, metadata: { ...pi.metadata, source: "site" } }));
    expect((await db().collection("bookings").get()).size).toBe(0);
  });
  it("clé Stripe de production hors production : intention de l'appli ignorée par le webhook", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    process.env.STRIPE_SECRET_KEY = "sk_live_factice";
    process.env.VERCEL_ENV = "preview";
    expect((await webhook(event(fake.store[o.paymentIntentId]))).status).toBe(200);
    expect((await db().collection("bookings").get()).size).toBe(0);
  });
});

describe("clé Stripe de production refusée hors production (D-034)", () => {
  it("routes /api/client/* et client absent : 503 payment_unavailable en préproduction, normales en production", async () => {
    const c = await mkClient("c");
    process.env.STRIPE_SECRET_KEY = "sk_live_factice";
    for (const env of ["preview", "development", undefined]) {
      if (env) process.env.VERCEL_ENV = env;
      else delete process.env.VERCEL_ENV;
      const r = await call(configRoute, c, undefined, "GET");
      expect(r.status, String(env)).toBe(503);
      expect((await r.json()).code).toBe("payment_unavailable");
      expect((await noShowRoute(jsonRequest("/api/rides/no-show", { token: c.token, body: { bookingId: "x" } }))).status).toBe(503);
    }
    process.env.VERCEL_ENV = "production";
    expect((await call(configRoute, c, undefined, "GET")).status).toBe(200);
    process.env.STRIPE_SECRET_KEY = "sk_test_factice";
    process.env.VERCEL_ENV = "preview";
    expect((await call(configRoute, c, undefined, "GET")).status).toBe(200);
  });
});

describe("webhook : finalisation en cours (verrou récent)", () => {
  it("in_progress -> 500 pour que Stripe retente ; autres refus -> 200", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const pi = fake.store[o.paymentIntentId];
    await db().collection("paymentClaims").doc(o.paymentIntentId).set({
      userId: c.uid, kind: "card", state: "finalizing", requestId: "x", leaseUntil: Timestamp.fromMillis(Date.now() + 60_000), createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
    });
    const ev = (p: any) => ({ id: `evt_ip_${p.id}`, type: "payment_intent.amount_capturable_updated", data: { object: p } });
    expect((await webhook(ev(pi))).status).toBe(500);
    expect((await webhook(ev({ ...pi, amount: 100 }))).status).toBe(200);
    expect((await db().collection("bookings").get()).size).toBe(0);
  });
});

describe("Google Maps : plafond global journalier et limites de débit Firestore", () => {
  const ac = (c: TestClient, input = "12 rue de rivoli") => call(autocompleteRoute, c, { input, sessionToken: "session-abcdef12" });
  const AUTO = () => new Response(JSON.stringify({ suggestions: [] }), { status: 200 });
  it("plafond atteint -> 503 maps_unavailable pour tous les comptes ; le cache ne consomme rien ; compteur Firestore", async () => {
    googleHandler = () => AUTO();
    await db().collection("settings").doc("pricing").set({ maps: { dailyCap: 3 } });
    const a = await mkClient("a");
    const b = await mkClient("b");
    expect((await ac(a)).status).toBe(200);
    expect((await ac(b)).status).toBe(200);
    expect((await ac(a)).status).toBe(200);
    const r = await ac(b);
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe("maps_unavailable");
    expect(google.calls.length).toBe(3);
    const usage = (await db().collection("clientMapsUsage").get()).docs.filter((d) => d.data().uid === undefined);
    expect(usage.length).toBe(1);
    expect(usage[0].data().count).toBe(3);
    expect(usage[0].data().expiresAt).toBeTruthy();
    // Lieu servi par le cache : ni appel Google ni consommation (même plafond atteint).
    const { detailsCache } = await import("@/lib/client/mapsCache");
    detailsCache.set("ChIJcacheplace1", { placeId: "ChIJcacheplace1", name: "X", address: "1 Rue A, 75001 Paris", lat: 48.86, lng: 2.34, postalCode: "75001" });
    expect((await call(detailsRoute, a, { placeId: "ChIJcacheplace1", sessionToken: "session-abcdef12" })).status).toBe(200);
    expect(google.calls.length).toBe(3);
  });
  it("plafond par compte : 429 daily_limit pour ce compte seulement, compteur par compte", async () => {
    googleHandler = () => AUTO();
    await db().collection("settings").doc("pricing").set({ maps: { perUserDailyCap: 2 } });
    const a = await mkClient("a");
    const b = await mkClient("b");
    expect((await ac(a)).status).toBe(200);
    expect((await ac(a, "10 rue de rivoli")).status).toBe(200);
    const r = await ac(a, "11 rue de rivoli");
    expect(r.status).toBe(429);
    expect((await r.json()).code).toBe("daily_limit");
    expect((await ac(b)).status).toBe(200);
    expect(google.calls.length).toBe(3);
    const mine = (await db().collection("clientMapsUsage").where("uid", "==", a.uid).get()).docs;
    expect(mine.length).toBe(1);
    expect(mine[0].data().count).toBe(2);
    const { validatePricingPatch } = await import("@/lib/client/pricingConfig");
    expect(validatePricingPatch({ maps: { perUserDailyCap: 300 } }).ok).toBe(true);
    expect(validatePricingPatch({ maps: { perUserDailyCap: -1 } }).ok).toBe(false);
  });
  it("plafond paramétrable par l'administrateur (0 = tout coupé), valeur hors bornes refusée", async () => {
    const { validatePricingPatch } = await import("@/lib/client/pricingConfig");
    expect(validatePricingPatch({ maps: { dailyCap: 5000 } }).ok).toBe(true);
    for (const bad of [-1, 1.5, "10", 2_000_000, null]) expect(validatePricingPatch({ maps: { dailyCap: bad } }).ok, String(bad)).toBe(false);
    expect(validatePricingPatch({ maps: { autre: 1 } }).ok).toBe(false);
    googleHandler = () => AUTO();
    await db().collection("settings").doc("pricing").set({ maps: { dailyCap: 0 } });
    expect((await ac(await mkClient("a"))).status).toBe(503);
    expect(google.calls.length).toBe(0);
  });
  it("devis relu sur Google (lieu hors cache) : le plafond s'applique aussi aux détails et aux itinéraires", async () => {
    await db().collection("settings").doc("pricing").set({ maps: { dailyCap: 3 } });
    const c = await mkClient("c");
    // Premier devis : 2 relectures de lieu + 1 itinéraire = 3 appels. Caches vidés : le suivant dépasse le plafond.
    const q1 = await call(quoteRoute, c, { depart: PLACES.versailles, arrivee: PLACES.nanterre, when: { mode: "later", at: day } });
    expect(q1.status).toBe(200);
    resetMapsCachesForTests();
    const q2 = await call(quoteRoute, c, { depart: PLACES.versailles, arrivee: PLACES.nanterre, when: { mode: "later", at: day } });
    expect(q2.status).toBe(503);
  });
  it("limites de débit des adresses en Firestore : 61e autocomplétion en une minute -> 429 avec Retry-After, compteur partagé entre instances", async () => {
    googleHandler = () => AUTO();
    const c = await mkClient("c");
    const W = Math.floor(Date.now() / MIN) * MIN;
    await db().collection("clientRateLimits").doc(`${c.uid}_autocomplete_${W}`).set({ uid: c.uid, bucket: "autocomplete", count: 59, expiresAt: ts(W + 2 * MIN) });
    // Si la minute change pendant le test, la fenêtre suivante accepte : on ne vérifie que dans la même minute.
    const first = await ac(c);
    const second = await ac(c);
    if (Math.floor(Date.now() / MIN) * MIN === W) {
      expect(first.status).toBe(200);
      expect(second.status).toBe(429);
      expect(Number(second.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
      expect((await db().collection("clientRateLimits").doc(`${c.uid}_autocomplete_${W}`).get()).data()!.count).toBe(60);
    }
  });
});

describe("numéro de téléphone vérifié (commande) et numéro du chauffeur", () => {
  it("commande refusée 409 phone_not_verified : profil non vérifié, ou numéro vérifié différent du numéro du profil ; aucune intention", async () => {
    for (const over of [{ phoneVerified: false }, { phoneVerified: null }, { phoneVerifiedNumber: "+33700000000" }, { phoneVerifiedNumber: null }, { phoneVerified: "true" }]) {
      const c = await mkClient("c" + Math.random().toString(36).slice(2, 6), over);
      const q = await json(await call(quoteRoute, c, { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: day } }));
      const r = await call(orderRoute, c, { quoteId: q.quoteId });
      expect(r.status, JSON.stringify(over)).toBe(409);
      expect((await r.json()).code).toBe("phone_not_verified");
    }
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();
  });
  it("profil vérifié : la réservation porte le numéro VÉRIFIÉ", async () => {
    const c = await mkClient("c", { phoneNumber: "+33611223344" });
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const f = await json(await call(finalizeRoute, c, undefined, "POST", { id: o.orderId }));
    expect((await bk(f.bookingId)).phone).toBe("+33611223344");
  });
  it("numéro du chauffeur : jamais avant « en route » si la fenêtre de suivi est fermée ; donné dès que la fenêtre s'ouvre ou à « en route »", async () => {
    const c = await mkClient("c");
    await assigned(c, "p1", { trackingOpensAt: ts(now() + 60 * MIN) });
    expect((await json(await call(detailRoute, c, undefined, "GET", { id: "p1" }))).driver.phone).toBeUndefined();
    await assigned(c, "p2", { trackingOpensAt: ts(now() - MIN) });
    expect((await json(await call(detailRoute, c, undefined, "GET", { id: "p2" }))).driver.phone).toBe("+33698765432");
    await assigned(c, "p3", { trackingOpensAt: ts(now() + 60 * MIN), driverEnRouteAt: ts(now()) });
    expect((await json(await call(detailRoute, c, undefined, "GET", { id: "p3" }))).driver.phone).toBe("+33698765432");
    await assigned(c, "p4", { status: "completed_by_driver" });
    expect((await json(await call(detailRoute, c, undefined, "GET", { id: "p4" }))).driver.phone).toBeUndefined();
  });
});
