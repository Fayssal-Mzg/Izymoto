// Lot M4a (SENSIBLE) — QA hostile : prix, commande, finalisation, webhook Stripe.
// Stripe (avec clés d'idempotence) et Resend simulés ; Google simulé ; émulateurs demo-izymoto.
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

import { calculerPrixCourse } from "@/lib/pricing";
import { POST as quoteRoute } from "@/app/api/client/quote/route";
import { POST as orderRoute } from "@/app/api/client/orders/route";
import { POST as finalizeRoute } from "@/app/api/client/orders/[id]/finalize/route";
import { POST as cancelRoute } from "@/app/api/client/rides/[id]/cancel/route";
import { POST as webhookRoute } from "@/app/api/webhooks/stripe/route";
import { runRideAction } from "@/lib/rides/actions";
import { resetMapsCachesForTests } from "@/lib/client/mapsCache";
import { resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { futureParisDate, jsonRequest, resetEmulators } from "./helpers";
import { db, installGoogleMock, mkClient, PLACES, POLY, registerPlace, seedDriver, type TestClient } from "./client-helpers";
import { freezeClock, installStripeFake, rawRequest, unfreezeClock } from "./client-hostile-helpers";

let fake: ReturnType<typeof installStripeFake>;
let google: ReturnType<typeof installGoogleMock> | null = null;
let routeMeters = 20000;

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
  routeMeters = 20000;
  withRoutes();
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
});
afterEach(() => {
  unfreezeClock();
  google?.restore();
  google = null;
  delete process.env.GOOGLE_ROUTES_API_KEY;
  delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
});

function withRoutes(handler?: Parameters<typeof installGoogleMock>[0]) {
  google?.restore();
  google = installGoogleMock(
    handler ?? (() => new Response(JSON.stringify({ routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters: routeMeters, duration: "1200s" }] }), { status: 200 }))
  );
}

const call = (route: any, c: TestClient | null, body?: unknown, params?: any) =>
  route(jsonRequest("/api/client/x", { token: c?.token, body }), params ? { params } : undefined);
const day = futureParisDate([1, 2, 3, 4], "14:00", 1);
const day2 = futureParisDate([1, 2, 3, 4], "15:00", 1);
const resetRates = async () => {
  const s = await db().collection("clientRateLimits").get();
  await Promise.all(s.docs.map((d) => d.ref.delete()));
};
const quoteBody = (when: any = { mode: "later", at: day }, over: any = {}) => ({ depart: PLACES.rivoli, arrivee: PLACES.orly, when, ...over });
async function mkQuote(c: TestClient, when?: any, over?: any) {
  const res = await call(quoteRoute, c, quoteBody(when, over));
  expect(res.status).toBe(200);
  return res.json();
}
async function ordered(c: TestClient, when?: any, extra: any = {}) {
  const q = await mkQuote(c, when);
  const res = await call(orderRoute, c, { quoteId: q.quoteId, ...extra });
  expect(res.status).toBe(200);
  return { q, o: await res.json() };
}
const piCreateCalls = () => stripeMock.paymentIntents.create.mock.calls.length;
const bookingsCount = async () => (await db().collection("bookings").get()).size;

// ============================================================================ PRIX

describe("prix : jamais un montant du client", () => {
  it("montants injectés dans le devis et la commande : ignorés, l'intention porte le prix serveur", async () => {
    const c = await mkClient("c");
    const inj = { totalCents: 1, prix: 1, price: 1, amount: 1, amountCents: 1, priceCents: 1, total: 1, "price.totalCents": 1 };
    const q = await (await call(quoteRoute, c, { ...quoteBody(), ...inj })).json();
    expect(q.price.totalCents).toBe(7600);
    const o = await (await call(orderRoute, c, { quoteId: q.quoteId, ...inj })).json();
    expect(o.totalCents).toBe(7600);
    expect(stripeMock.paymentIntents.create.mock.calls[0][0].amount).toBe(7600);
    expect((await db().collection("clientQuotes").doc(q.quoteId).get()).data()!.totalCents).toBe(7600);
  });
  it("prix affiché : 1, -5, 7600,5 -> 409 price_changed ; chaîne -> 400 ; absent ou 7600,4 -> accepté ; jamais de PaymentIntent pour un 409", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c);
    for (const bad of [1, -5, 0, 7600.5, 1e12]) {
      const res = await call(orderRoute, c, { quoteId: q.quoteId, expectedTotalCents: bad });
      expect(res.status, String(bad)).toBe(409);
      expect(await res.json()).toMatchObject({ code: "price_changed", newTotalCents: 7600 });
    }
    expect(piCreateCalls()).toBe(0);
    await resetRates();
    for (const bad of ["7600", true, [], {}]) {
      expect((await call(orderRoute, c, { quoteId: q.quoteId, expectedTotalCents: bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await call(orderRoute, c, { quoteId: q.quoteId, expectedTotalCents: 7600.4 })).status).toBe(200);
  });
  it("devis modifié côté base (montant, adresse, propriétaire) : le prix est recalculé, jamais lu", async () => {
    const c = await mkClient("c");
    const other = await mkClient("o");
    const q1 = await mkQuote(c);
    await db().collection("clientQuotes").doc(q1.quoteId).update({ totalCents: 100 });
    const r1 = await call(orderRoute, c, { quoteId: q1.quoteId });
    expect(r1.status).toBe(409);
    expect(await r1.json()).toMatchObject({ code: "price_changed", newTotalCents: 7600 });
    // Adresse de départ remplacée par une adresse hors forfait sans distance : le total stocké ne colle plus.
    const q2 = await mkQuote(c);
    await db().collection("clientQuotes").doc(q2.quoteId).update({ "depart.address": PLACES.versailles.address });
    expect((await call(orderRoute, c, { quoteId: q2.quoteId })).status).toBe(409);
    // Propriétaire changé : 404 pour l'ancien propriétaire.
    const q3 = await mkQuote(c);
    await db().collection("clientQuotes").doc(q3.quoteId).update({ uid: other.uid });
    expect((await call(orderRoute, c, { quoteId: q3.quoteId })).status).toBe(404);
    expect(piCreateCalls()).toBe(0);
  });
  it("devis d'un autre compte : réponse identique à un devis inexistant, et le propriétaire garde sa commande", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const q = await mkQuote(a);
    const stranger = await call(orderRoute, b, { quoteId: q.quoteId });
    const ghost = await call(orderRoute, b, { quoteId: "2f6c1d0e-0000-4000-8000-000000000000" });
    expect(stranger.status).toBe(404);
    expect(await stranger.json()).toEqual(await ghost.json());
    expect(piCreateCalls()).toBe(0);
    expect((await db().collection("clientQuotes").doc(q.quoteId).get()).data()!.order).toBeNull();
    expect((await call(orderRoute, a, { quoteId: q.quoteId })).status).toBe(200);
  });
  it("devis rejoué : après autorisation 409 already_authorized, après capture ou annulation 409 quote_used", async () => {
    const c = await mkClient("c");
    const { q, o } = await ordered(c);
    expect((await call(orderRoute, c, { quoteId: q.quoteId })).status).toBe(200);
    fake.authorize(o.paymentIntentId);
    const r1 = await call(orderRoute, c, { quoteId: q.quoteId });
    expect(r1.status).toBe(409);
    expect((await r1.json()).code).toBe("already_authorized");
    fake.store[o.paymentIntentId].status = "succeeded";
    expect((await (await call(orderRoute, c, { quoteId: q.quoteId })).json()).code).toBe("quote_used");
    fake.store[o.paymentIntentId].status = "canceled";
    expect((await (await call(orderRoute, c, { quoteId: q.quoteId })).json()).code).toBe("quote_used");
    expect(piCreateCalls()).toBe(1);
  });
  it("devis expiré : valide à l'instant exact d'expiration, expiré une milliseconde après", async () => {
    const c = await mkClient("c");
    const clock = freezeClock();
    const t0 = clock.now();
    const q = await mkQuote(c);
    expect(Date.parse(q.expiresAt)).toBe(t0 + 600_000);
    clock.set(t0 + 600_000 + 1);
    const late = await call(orderRoute, c, { quoteId: q.quoteId });
    expect(late.status).toBe(409);
    expect((await late.json()).code).toBe("quote_expired");
    expect(piCreateCalls()).toBe(0);
    clock.set(t0 + 600_000);
    expect((await call(orderRoute, c, { quoteId: q.quoteId })).status).toBe(200);
  });
  it("départ programmé devenu trop proche entre le devis et la commande : 409 quote_expired", async () => {
    const c = await mkClient("c");
    const clock = freezeClock();
    const t0 = clock.now();
    const q = await mkQuote(c, { mode: "later", at: new Date(t0 + 16 * 60_000).toISOString() });
    clock.set(t0 + 7 * 60_000); // départ dans 9 min
    const r = await call(orderRoute, c, { quoteId: q.quoteId });
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("quote_expired");
    expect(piCreateCalls()).toBe(0);
  });
  it("configuration modifiée entre devis et commande : price_changed dans les deux sens, sans effet, puis commande possible si rétablie", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c, { mode: "now" });
    const total = q.price.totalCents;
    await db().collection("settings").doc("pricing").set({ priority: { enabled: false } });
    resetPricingConfigCache();
    const down = await call(orderRoute, c, { quoteId: q.quoteId });
    expect(down.status).toBe(409);
    expect(await down.json()).toMatchObject({ code: "price_changed", newTotalCents: total - 2000, previousTotalCents: total });
    await db().collection("settings").doc("pricing").set({ priority: { enabled: true, amountCents: 5000 } });
    resetPricingConfigCache();
    expect(await (await call(orderRoute, c, { quoteId: q.quoteId })).json()).toMatchObject({ code: "price_changed", newTotalCents: total + 3000 });
    expect(piCreateCalls()).toBe(0);
    await db().collection("settings").doc("pricing").set({ priority: { enabled: true, amountCents: 2000 } });
    resetPricingConfigCache();
    expect((await call(orderRoute, c, { quoteId: q.quoteId })).status).toBe(200);
  });
  it("frontière priorité (75 min) franchie entre devis et commande : price_changed, jamais un prix périmé", async () => {
    const c = await mkClient("c");
    const clock = freezeClock();
    const t0 = clock.now();
    const q = await mkQuote(c, { mode: "later", at: new Date(t0 + 76 * 60_000).toISOString() });
    expect(q.price.breakdown.map((l: any) => l.code)).not.toContain("priority");
    clock.set(t0 + 2 * 60_000);
    const r = await call(orderRoute, c, { quoteId: q.quoteId });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: "price_changed", newTotalCents: q.price.totalCents + 2000 });
  });
});

describe("prix : parité avec le site, frontières et arrondis", () => {
  it("frontière 75 min : priorité à 74 min 59 s, pas à 75 min pile ; réservation tardive jusqu'à 2 h", async () => {
    const c = await mkClient("c");
    const clock = freezeClock();
    const t0 = clock.now();
    const q = async (offsetMs: number) => (await call(quoteRoute, c, quoteBody({ mode: "later", at: new Date(t0 + offsetMs).toISOString() }))).json();
    const codes = (j: any) => j.price.breakdown.map((l: any) => l.code);
    expect(codes(await q(75 * 60_000 - 1000))).toEqual(expect.arrayContaining(["late", "priority"]));
    const exact = await q(75 * 60_000);
    expect(codes(exact)).toContain("late");
    expect(codes(exact)).not.toContain("priority");
    expect(codes(await q(2 * 3600_000 - 1000))).toContain("late");
    expect(codes(await q(2 * 3600_000))).not.toContain("late");
    for (const off of [75 * 60_000 - 1000, 75 * 60_000, 2 * 3600_000 - 1000, 2 * 3600_000, 20 * 60_000]) {
      const j = await q(off);
      const site = calculerPrixCourse({ depart: PLACES.rivoli.address, arrivee: PLACES.orly.address, distanceKm: null, reservationDate: new Date(t0 + off), prioriteReservation: false }, new Date(t0));
      expect(j.price.totalCents, `+${off}ms`).toBe(site.totalCents + (off < 75 * 60_000 ? 2000 : 0));
      expect(j.price.breakdown.reduce((a: number, l: any) => a + l.amountCents, 0)).toBe(j.price.totalCents);
    }
  });
  it("frontières d'heure : 19h59 rien, 20h soir, 22h59 soir, 23h nuit, 5h59 nuit, 6h soir, 6h59 soir, 7h rien", async () => {
    const c = await mkClient("c");
    const expect_: Array<[string, string[]]> = [
      ["19:59", []], ["20:00", ["evening"]], ["22:59", ["evening"]], ["23:00", ["night"]],
      ["05:59", ["night"]], ["06:00", ["evening"]], ["06:59", ["evening"]], ["07:00", []],
    ];
    for (const [time, codes] of expect_) {
      const at = futureParisDate([2], time, 4);
      const j = await (await call(quoteRoute, c, quoteBody({ mode: "later", at }))).json();
      expect(j.price.breakdown.map((l: any) => l.code).filter((x: string) => x !== "base"), time).toEqual(codes);
      const site = calculerPrixCourse({ depart: PLACES.rivoli.address, arrivee: PLACES.orly.address, distanceKm: null, reservationDate: at, prioriteReservation: false });
      expect(j.price.totalCents, time).toBe(site.totalCents);
    }
  });
  it("week-end : vendredi 23h30 nuit seule ; samedi 00h30 nuit + week-end ; dimanche 23h30 nuit + week-end ; lundi 00h30 nuit seule", async () => {
    const c = await mkClient("c");
    const cases: Array<[number, string, string[]]> = [
      [5, "23:30", ["night"]], [6, "00:30", ["night", "weekend"]], [0, "23:30", ["night", "weekend"]], [1, "00:30", ["night"]],
      [6, "14:00", ["weekend"]], [0, "14:00", ["weekend"]],
    ];
    for (const [wd, time, codes] of cases) {
      const j = await (await call(quoteRoute, c, quoteBody({ mode: "later", at: futureParisDate([wd], time, 4) }))).json();
      expect(j.price.breakdown.map((l: any) => l.code).filter((x: string) => x !== "base"), `${wd} ${time}`).toEqual(codes);
    }
  });
  it("changements d'heure (mars et octobre) : même prix que le site, jamais d'erreur serveur", async () => {
    const c = await mkClient("c");
    const lastSunday = (y: number, m: number) => {
      const d = new Date(Date.UTC(y, m + 1, 0));
      d.setUTCDate(d.getUTCDate() - d.getUTCDay());
      return d.toISOString().slice(0, 10);
    };
    const now = Date.now();
    const days = [2026, 2027, 2028].flatMap((y) => [lastSunday(y, 2), lastSunday(y, 9)]).filter((d) => Date.parse(d) > now + 3 * 86400_000 && Date.parse(d) < now + 360 * 86400_000);
    expect(days.length).toBeGreaterThan(0);
    for (const d of days) {
      for (const time of ["01:59", "02:30", "03:00", "03:30"]) {
        const at = `${d}T${time}`;
        const res = await call(quoteRoute, c, quoteBody({ mode: "later", at }));
        expect(res.status, at).toBe(200);
        const site = calculerPrixCourse({ depart: PLACES.rivoli.address, arrivee: PLACES.orly.address, distanceKm: null, reservationDate: at, prioriteReservation: false });
        expect((await res.json()).price.totalCents, at).toBe(site.totalCents);
      }
    }
  });
  it("dates limites : +15 min pile accepté, 1 ms de moins refusé ; +366 jours pile accepté, 1 ms de plus refusé ; passé et invalides", async () => {
    const c = await mkClient("c");
    const clock = freezeClock();
    const t0 = clock.now();
    const q = async (at: unknown) => call(quoteRoute, c, quoteBody({ mode: "later", at }));
    const iso = (ms: number) => new Date(t0 + ms).toISOString();
    expect((await q(iso(15 * 60_000))).status).toBe(200);
    const soon = await q(iso(15 * 60_000 - 1));
    expect(soon.status).toBe(400);
    expect((await soon.json()).code).toBe("date_too_soon");
    await resetRates();
    expect((await q(iso(366 * 86400_000))).status).toBe(200);
    const far = await q(iso(366 * 86400_000 + 1));
    expect((await far.json()).code).toBe("date_too_far");
    expect((await (await q(iso(-1000))).json()).code).toBe("date_in_past");
    await resetRates();
    for (const bad of ["", "pas une date", "2026-13-45T99:99", "0000-00-00", "x".repeat(10_000), "9999-12-31T23:59", "-1", "NaN"]) {
      const r = await q(bad);
      expect(r.status, String(bad).slice(0, 20)).toBe(400);
    }
    for (const bad of [12345, null, {}, [], true]) expect((await q(bad)).status).toBe(400);
  });
  it("arrondis hors forfait : kilomètre à 100 m près, puis palier de 5 € ; somme du détail = total", async () => {
    withRoutes();
    const c = await mkClient("c");
    const grid = [11_000, 11_049, 11_050, 19_949, 19_950, 20_000, 20_049, 20_050, 20_800, 21_000, 33_333, 60_000, 79_949];
    for (const m of grid) {
      routeMeters = m;
      resetMapsCachesForTests();
      const j = await (await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: PLACES.versailles, arrivee: PLACES.nanterre }))).json();
      const km = Math.round(m / 100) / 10;
      const base = Math.round((30 + 3 * km) / 5) * 5 * 100;
      const stored = (await db().collection("clientQuotes").doc(j.quoteId).get()).data()!;
      expect(stored.distanceKm, `${m} m`).toBe(km);
      expect(j.price.totalCents, `${m} m`).toBe(base);
      expect(j.price.totalCents % 500).toBe(0);
      expect(j.price.breakdown.reduce((a: number, l: any) => a + l.amountCents, 0)).toBe(j.price.totalCents);
      const site = calculerPrixCourse({ depart: PLACES.versailles.address, arrivee: PLACES.nanterre.address, distanceKm: km, reservationDate: day, prioriteReservation: false });
      expect(j.price.totalCents).toBe(site.totalCents);
    }
  });
  it("seuil de longue distance : 79,9 km = prix ferme, 80,0 km (79 950 m) = devis ; au-delà de 250 km = refus", async () => {
    withRoutes();
    const c = await mkClient("c");
    const q = async (m: number) => {
      routeMeters = m;
      resetMapsCachesForTests();
      return (await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: PLACES.versailles, arrivee: PLACES.nanterre }))).json();
    };
    expect((await q(79_949)).requiresDevis).toBe(false);
    const edge = await q(79_950);
    expect(edge).toMatchObject({ requiresDevis: true, reason: "long_distance", quoteId: null, price: null });
    expect((await q(250_000)).requiresDevis).toBe(true);
    routeMeters = 260_000;
    resetMapsCachesForTests();
    const tooFar = await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: PLACES.versailles, arrivee: PLACES.nanterre }));
    expect(tooFar.status).toBe(400);
    expect((await tooFar.json()).code).toBe("distance_invalid");
  });
  it("Google renvoie une réponse inutilisable : hors forfait -> 502 routes_failed ; forfait -> prix ferme sans itinéraire", async () => {
    const bad: unknown[] = [
      { routes: [] }, { routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters: 0, duration: "10s" }] },
      { routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters: -5, duration: "10s" }] },
      { routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters: "20000", duration: "10s" }] },
      { routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters: 20000, duration: "abc" }] },
      { routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters: 20000, duration: "0s" }] },
      { routes: [{ distanceMeters: 20000, duration: "10s" }] },
      { routes: [{ polyline: { encodedPolyline: "x".repeat(100_001) }, distanceMeters: 20000, duration: "10s" }] },
      null,
    ];
    const c = await mkClient("c");
    for (const b of bad) {
      await resetRates();
      google?.restore();
      withRoutes(() => new Response(JSON.stringify(b), { status: 200 }));
      resetMapsCachesForTests();
      const hf = await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: PLACES.versailles, arrivee: PLACES.nanterre }));
      expect(hf.status, JSON.stringify(b)?.slice(0, 60)).toBe(502);
      const fp = await call(quoteRoute, c, quoteBody());
      expect(fp.status).toBe(200);
      expect((await fp.json()).route).toBeNull();
    }
  });
  it("adresses et coordonnées envoyées par l'appli : jamais lues, le serveur relit placeId (Orly, Roissy, La Défense, Versailles)", async () => {
    const c = await mkClient("c");
    const honest = await (await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: PLACES.gareNord, arrivee: PLACES.orly }))).json();
    const fakeOrly = { ...PLACES.orly, address: PLACES.rivoli.address, lat: PLACES.rivoli.lat, lng: PLACES.rivoli.lng };
    const r = await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: PLACES.gareNord, arrivee: fakeOrly }));
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.price.totalCents).toBe(honest.price.totalCents);
    expect(j.arrivee).toEqual({ address: PLACES.orly.address, lat: PLACES.orly.lat, lng: PLACES.orly.lng });
    // Sans référence serveur (adresse et coordonnées libres) : refusé.
    for (const free of [{ address: PLACES.orly.address, lat: PLACES.orly.lat, lng: PLACES.orly.lng }, { placeId: 12 }, { placeId: "../x" }, { reverseId: "pas-un-uuid" }, { shortcutId: "inconnu" }, {}, null, "ChIJtest_orly"]) {
      await resetRates();
      const bad = await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { arrivee: free }));
      expect(bad.status, JSON.stringify(free)).toBe(400);
      expect((await bad.json()).code).toBe("invalid_address");
    }
    expect((await db().collection("clientQuotes").get()).size).toBe(2);
  });
  it("hors forfait : les coordonnées viennent du serveur ; un point menti (Nanterre au lieu de Versailles) ne change pas le prix", async () => {
    const c = await mkClient("c");
    const lie = { ...PLACES.versailles, lat: PLACES.nanterre.lat + 0.005, lng: PLACES.nanterre.lng + 0.005 };
    const res = await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: lie, arrivee: PLACES.nanterre }));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.price.totalCents).toBeGreaterThanOrEqual(8000);
    expect(j.depart.lat).toBe(PLACES.versailles.lat);
  });
  it("hors forfait : distance routière incohérente avec la ligne droite (1 km pour 13 km) -> 502 routes_failed, jamais un prix", async () => {
    routeMeters = 1000;
    const c = await mkClient("c");
    const res = await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: PLACES.versailles, arrivee: PLACES.nanterre }));
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("routes_failed");
    routeMeters = 90_000;
    expect((await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: PLACES.versailles, arrivee: PLACES.nanterre }))).status).toBe(502);
    expect((await db().collection("clientQuotes").get()).size).toBe(0);
  });
});

// ============================================================================ COMMANDE

describe("commande : concurrence et idempotence", () => {
  it("six appels simultanés avec le même devis : un seul PaymentIntent (même clé d'idempotence), mêmes paramètres, un seul rattachement", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c);
    const rs = await Promise.all(Array.from({ length: 6 }, () => call(orderRoute, c, { quoteId: q.quoteId })));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    const bodies = await Promise.all(rs.map((r) => r.json()));
    expect(new Set(bodies.map((b) => b.paymentIntentId)).size).toBe(1);
    expect(new Set(bodies.map((b) => b.clientSecret)).size).toBe(1);
    expect(Object.keys(fake.store).filter((k) => k.startsWith("pi_")).length).toBe(1);
    const keys = stripeMock.paymentIntents.create.mock.calls.map((x: any[]) => x[1]?.idempotencyKey);
    expect(new Set(keys)).toEqual(new Set([`client-order-pi-${q.quoteId}`]));
    expect((await db().collection("clientQuotes").doc(q.quoteId).get()).data()!.order.intentId).toBe(bodies[0].paymentIntentId);
    expect(stripeMock.customers.create.mock.calls.length).toBeGreaterThan(0);
    expect(new Set((await db().collection("stripeCustomers").get()).docs.map((d) => d.data().customerId)).size).toBe(1);
  });
  it("deux devis différents du même client : deux PaymentIntents distincts, même Customer", async () => {
    const c = await mkClient("c");
    const a = (await ordered(c)).o;
    const b = (await ordered(c, { mode: "later", at: day2 })).o;
    expect(a.paymentIntentId).not.toBe(b.paymentIntentId);
    expect(a.customerId).toBe(b.customerId);
  });
  it("note : 500 caractères acceptés, 501 refusés ; non-texte refusé ; espaces seuls = aucune note ; bagages : seulement 0 à 5 entiers", async () => {
    const c = await mkClient("c");
    const q = await mkQuote(c);
    for (const bad of ["x".repeat(501), 5, {}, [], true]) {
      expect((await call(orderRoute, c, { quoteId: q.quoteId, note: bad })).status, JSON.stringify(bad)?.slice(0, 20)).toBe(400);
    }
    await resetRates();
    for (const bad of [-1, 6, 1.5, "2", true, [], {}, 1e9]) {
      expect((await call(orderRoute, c, { quoteId: q.quoteId, luggage: bad })).status, JSON.stringify(bad)).toBe(400);
    }
    await resetRates();
    for (const bad of ["", "not-a-uuid", "2F6C1D0E-0000-4000-8000-000000000000", "../x", 12, null, [], {}, "a".repeat(5000)]) {
      expect((await call(orderRoute, c, { quoteId: bad })).status, JSON.stringify(bad)?.slice(0, 20)).toBe(400);
    }
    expect((await call(orderRoute, c, { quoteId: q.quoteId, note: "x".repeat(500), luggage: 5 })).status).toBe(200);
    expect(piCreateCalls()).toBe(1);
  });
  it("corps invalide : tableau, JSON cassé, vide, texte -> 400 ; sans corps -> 400", async () => {
    const c = await mkClient("c");
    for (const raw of ["[]", "{", "", "null", '"x"', "12"]) {
      const r = await orderRoute(rawRequest("/api/client/orders", { token: c.token, raw }));
      expect(r.status, raw).toBe(400);
      expect((await r.json()).code).toBe("invalid_request");
    }
  });
  it("profil sans téléphone, avec téléphone trop court, ou absent : 400 phone_required, aucune intention", async () => {
    const c = await mkClient("c", { phoneNumber: "" });
    const short = await mkClient("s", { phoneNumber: "12 34" });
    const nodoc = await mkClient("n");
    await db().collection("users").doc(nodoc.uid).delete();
    for (const who of [c, short, nodoc]) {
      const q = await mkQuote(who);
      const r = await call(orderRoute, who, { quoteId: q.quoteId });
      expect(r.status).toBe(400);
      expect((await r.json()).code).toBe("phone_required");
    }
    expect(piCreateCalls()).toBe(0);
  });
});

describe("finalisation : paiement, propriété, cohérence", () => {
  it("paiement annulé, en cours ou capturé ailleurs : 409 payment_not_authorized, jamais de réservation", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    for (const status of ["canceled", "processing", "requires_action", "succeeded", "requires_confirmation"]) {
      fake.store[o.paymentIntentId].status = status;
      const r = await call(finalizeRoute, c, undefined, { id: o.orderId });
      expect(r.status, status).toBe(409);
      expect(await r.json()).toMatchObject({ code: "payment_not_authorized", stripeStatus: status });
    }
    expect(await bookingsCount()).toBe(0);
    expect((await db().collection("ridePool").get()).size).toBe(0);
    expect(emailSend).not.toHaveBeenCalled();
  });
  it("autorisation posée puis capture par l'admin : la finalisation rejouée reste 200 (même réservation)", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const first = await (await call(finalizeRoute, c, undefined, { id: o.orderId })).json();
    fake.store[o.paymentIntentId].status = "succeeded";
    const again = await call(finalizeRoute, c, undefined, { id: o.orderId });
    expect(again.status).toBe(200);
    expect((await again.json()).bookingId).toBe(first.bookingId);
    expect(await bookingsCount()).toBe(1);
  });
  it("identifiants de commande forgés ou d'un autre compte : 404 order_not_found identiques, aucun effet", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const { o } = await ordered(a);
    fake.authorize(o.paymentIntentId);
    const own = await mkQuote(b); // devis du client b sans commande
    const forged = [o.orderId, own.quoteId, o.paymentIntentId, "pi_123", "../x", "null", "a".repeat(300), "%2e%2e", "2f6c1d0e-0000-4000-8000-000000000000", "2F6C1D0E-0000-4000-8000-000000000000"];
    const bodies = new Set<string>();
    for (const id of forged) {
      const r = await call(finalizeRoute, b, undefined, { id });
      expect(r.status, id).toBe(404);
      bodies.add(JSON.stringify(await r.json()));
    }
    expect(bodies.size).toBe(1);
    expect(await bookingsCount()).toBe(0);
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
  });
  it("corps et paramètres injectés (paymentIntentId, userId, driverId, status) : ignorés, la réservation est celle du jeton", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const { o: oa } = await ordered(a);
    const { o: ob } = await ordered(b);
    fake.authorize(oa.paymentIntentId);
    fake.authorize(ob.paymentIntentId);
    // b tente de finaliser sa commande en désignant le PaymentIntent de a.
    const res = await finalizeRoute(
      jsonRequest(`/api/client/orders/${ob.orderId}/finalize?paymentIntentId=${oa.paymentIntentId}&userId=${a.uid}`, {
        token: b.token,
        body: { paymentIntentId: oa.paymentIntentId, userId: a.uid, driverId: "drv1", status: "completed", prix: 1 },
      }),
      { params: { id: ob.orderId } }
    );
    expect(res.status).toBe(200);
    const bk = (await db().collection("bookings").doc((await res.json()).bookingId).get()).data()!;
    expect(bk).toMatchObject({ userId: b.uid, paymentId: ob.paymentIntentId, status: "awaiting_driver", prix: 76 });
    expect(bk.driverId).toBeUndefined();
    expect((await db().collection("bookings").doc(`card_${oa.paymentIntentId}`).get()).exists).toBe(false);
  });
  it("PaymentIntent d'un autre client (métadonnées ou montant ne collent pas) : 409 order_inconsistent, aucune réservation ; réouverture : 404", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const mutate: Array<[string, (pi: any) => void]> = [
      ["userId d'un autre", (pi) => (pi.metadata.userId = b.uid)],
      ["quoteId d'une autre commande", (pi) => (pi.metadata.quoteId = "2f6c1d0e-0000-4000-8000-000000000000")],
      ["montant inférieur", (pi) => (pi.amount = pi.amount - 1)],
      ["montant supérieur", (pi) => (pi.amount = pi.amount + 1)],
    ];
    for (const [name, fn] of mutate) {
      const { o } = await ordered(a);
      fake.authorize(o.paymentIntentId);
      fn(fake.store[o.paymentIntentId]);
      const r = await call(finalizeRoute, a, undefined, { id: o.orderId });
      expect(r.status, name).toBe(409);
      expect((await r.json()).code, name).toBe("order_inconsistent");
    }
    expect(await bookingsCount()).toBe(0);
    // Réouverture d'un devis dont l'intention appartient à quelqu'un d'autre.
    const { q, o } = await ordered(a);
    fake.store[o.paymentIntentId].metadata.userId = b.uid;
    const re = await call(orderRoute, a, { quoteId: q.quoteId });
    expect(re.status).toBe(404);
    expect((await re.json()).code).toBe("quote_not_found");
  });
  it("verrou de paiement : pris par un autre compte -> order_inconsistent ; rejeté -> payment_rejected ; récent -> in_progress ; aucune réservation", async () => {
    const a = await mkClient("a");
    const other = await mkClient("o");
    const mk = async (state: string, userId: string, _i: number) => {
      const { o } = await ordered(a);
      fake.authorize(o.paymentIntentId);
      await db().collection("paymentClaims").doc(o.paymentIntentId).set({
        userId, kind: "card", state, requestId: "x", leaseUntil: Timestamp.fromMillis(Date.now() + 60_000), createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
      return o;
    };
    const expectCode = async (o: any, code: string) => {
      const r = await call(finalizeRoute, a, undefined, { id: o.orderId });
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe(code);
    };
    await expectCode(await mk("finalizing", other.uid, 0), "order_inconsistent");
    await expectCode(await mk("rejected", a.uid, 1), "payment_rejected");
    await expectCode(await mk("finalizing", a.uid, 2), "in_progress");
    expect(await bookingsCount()).toBe(0);
  });
  it("réservation déjà présente sous cet identifiant mais d'un autre compte : jamais renvoyée ni écrasée", async () => {
    const a = await mkClient("a");
    const victim = await mkClient("v");
    const { o } = await ordered(a);
    fake.authorize(o.paymentIntentId);
    await db().collection("bookings").doc(`card_${o.paymentIntentId}`).set({ userId: victim.uid, status: "awaiting_driver", paymentId: o.paymentIntentId, serverFinalized: true });
    const r = await call(finalizeRoute, a, undefined, { id: o.orderId });
    expect(r.status).toBe(409);
    expect((await db().collection("bookings").doc(`card_${o.paymentIntentId}`).get()).data()!.userId).toBe(victim.uid);
  });
  it("carte différée : intention non confirmée, métadonnées étrangères, six appels simultanés -> une seule réservation card_saved", async () => {
    const c = await mkClient("c");
    const far = { mode: "later", at: futureParisDate([1, 2, 3, 4], "14:00", 12) };
    const { o } = await ordered(c, far);
    expect(o.intentType).toBe("setup");
    expect((await call(finalizeRoute, c, undefined, { id: o.orderId })).status).toBe(409);
    fake.store[o.setupIntentId].status = "succeeded";
    fake.store[o.setupIntentId].metadata.userId = "autre";
    expect((await (await call(finalizeRoute, c, undefined, { id: o.orderId })).json()).code).toBe("order_inconsistent");
    fake.store[o.setupIntentId].metadata.userId = c.uid;
    const rs = await Promise.all(Array.from({ length: 6 }, () => call(finalizeRoute, c, undefined, { id: o.orderId })));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(new Set((await Promise.all(rs.map((r) => r.json()))).map((j) => j.bookingId)).size).toBe(1);
    expect(await bookingsCount()).toBe(1);
    expect((await db().collection("bookings").doc(`deferred_${o.setupIntentId}`).get()).data()).toMatchObject({ paymentStatus: "card_saved", userId: c.uid, deferredHold: true });
    expect(emailSend).toHaveBeenCalledTimes(1);
  });
  it("finalisation rejouée après annulation : la course reste annulée, hors pool, aucun nouvel e-mail", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const f = await (await call(finalizeRoute, c, undefined, { id: o.orderId })).json();
    expect(emailSend).toHaveBeenCalledTimes(1);
    const cancel = await cancelRoute(jsonRequest("/x", { token: c.token, body: {} }), { params: { id: f.bookingId } });
    expect(cancel.status).toBe(200);
    const again = await call(finalizeRoute, c, undefined, { id: o.orderId });
    expect(again.status).toBe(200);
    const b = (await db().collection("bookings").doc(f.bookingId).get()).data()!;
    expect(b.status).toBe("cancelled");
    expect((await db().collection("ridePool").doc(f.bookingId).get()).exists).toBe(false);
    expect(emailSend).toHaveBeenCalledTimes(1);
  });
  it("finalisation rejouée après annulation : la réponse annonce « cancelled », pas « searching »", async () => {
    const c = await mkClient("c");
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const f = await (await call(finalizeRoute, c, undefined, { id: o.orderId })).json();
    await cancelRoute(jsonRequest("/x", { token: c.token, body: {} }), { params: { id: f.bookingId } });
    const again = await (await call(finalizeRoute, c, undefined, { id: o.orderId })).json();
    expect(again.status).toBe("cancelled");
  });
  it("e-mail de confirmation : texte échappé (nom, adresses), et la note libre du client n'y figure pas", async () => {
    const c = await mkClient("c", { displayName: `<img src=x onerror=alert(1)> "Bob"` });
    const q = await (await call(quoteRoute, c, quoteBody({ mode: "later", at: day }, { depart: registerPlace("gras", { ...PLACES.rivoli, address: "10 Rue <b>gras</b>, 75001 Paris" }) }))).json();
    const o = await (await call(orderRoute, c, { quoteId: q.quoteId, note: `<script>alert(1)</script>` })).json();
    fake.authorize(o.paymentIntentId);
    expect((await call(finalizeRoute, c, undefined, { id: o.orderId })).status).toBe(200);
    const html: string = emailSend.mock.calls[0][0].html;
    for (const raw of ["<script>", "<img src=x", "<b>gras</b>"]) expect(html).not.toContain(raw);
    expect(html).toContain("&lt;b&gt;gras&lt;/b&gt;");
    expect(html).not.toContain("script");
  });
  it("D-003 : un chauffeur au même téléphone (autre format) ne peut pas accepter la course d'un client", async () => {
    const c = await mkClient("c", { phoneNumber: "06 12 34 56 78" });
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const f = await (await call(finalizeRoute, c, undefined, { id: o.orderId })).json();
    const sameDriver = await mkClient("d1");
    await seedDriver(sameDriver.uid, { phone: "+33 6 12 34 56 78" });
    await expect(runRideAction(sameDriver.uid, "accept", f.bookingId)).rejects.toMatchObject({ code: "OWN_RIDE" });
    const free = await mkClient("d2");
    await seedDriver(free.uid, { phone: "+33 7 00 00 00 01" });
    await expect(runRideAction(free.uid, "accept", f.bookingId)).resolves.toBeTruthy();
  });
});

// ============================================================================ WEBHOOK

describe("webhook Stripe : rejeu et désordre sur une course de l'appli", () => {
  const send = async (type: string, obj: Record<string, unknown>, id = `evt_${Math.random().toString(36).slice(2)}`) => {
    stripeMock.webhooks.constructEvent.mockReturnValue({ id, type, data: { object: { metadata: {}, ...obj } } });
    return webhookRoute(new Request("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": "s" }, body: "{}" }));
  };
  async function finalized(c: TestClient) {
    const { o } = await ordered(c);
    fake.authorize(o.paymentIntentId);
    const f = await (await call(finalizeRoute, c, undefined, { id: o.orderId })).json();
    return { o, f };
  }
  const pushIds = async () => (await db().collection("pushEvents").get()).docs.map((d) => d.id);

  it("signature absente ou invalide : 400, aucun effet", async () => {
    expect((await webhookRoute(new Request("http://localhost/api/webhooks/stripe", { method: "POST", body: "{}" }))).status).toBe(400);
    stripeMock.webhooks.constructEvent.mockImplementation(() => { throw new Error("bad sig"); });
    expect((await webhookRoute(new Request("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": "x" }, body: "{}" }))).status).toBe(400);
  });
  it("amount_capturable_updated rejoué trois fois sur une course déjà finalisée : rien ne bouge, une seule entrée au pool", async () => {
    const c = await mkClient("c");
    const { o, f } = await finalized(c);
    const before = (await db().collection("bookings").doc(f.bookingId).get()).data()!;
    for (let i = 0; i < 3; i++) expect((await send("payment_intent.amount_capturable_updated", { id: o.paymentIntentId, amount: 7600 })).status).toBe(200);
    const after = (await db().collection("bookings").doc(f.bookingId).get()).data()!;
    expect(after).toMatchObject({ status: "awaiting_driver", paymentStatus: "authorized", userId: c.uid, prix: before.prix });
    expect((await db().collection("ridePool").get()).size).toBe(1);
    expect((await pushIds()).filter((k) => k.startsWith("ride_available:")).length).toBe(1);
  });
  it("événement tardif après annulation libre : la course reste annulée et libérée, hors pool, aucune notification de nouvelle course", async () => {
    const c = await mkClient("c");
    const { o, f } = await finalized(c);
    const before = (await pushIds()).length;
    expect((await cancelRoute(jsonRequest("/x", { token: c.token, body: {} }), { params: { id: f.bookingId } })).status).toBe(200);
    for (const type of ["payment_intent.amount_capturable_updated", "payment_intent.canceled", "payment_intent.canceled"]) {
      expect((await send(type, { id: o.paymentIntentId, amount: 7600 })).status).toBe(200);
    }
    const b = (await db().collection("bookings").doc(f.bookingId).get()).data()!;
    expect(b).toMatchObject({ status: "cancelled", paymentStatus: "released" });
    expect((await db().collection("ridePool").doc(f.bookingId).get()).exists).toBe(false);
    const ids = await pushIds();
    expect(ids.length).toBe(before);
    expect(ids.some((k) => k.startsWith("ride_cancelled:") && k.endsWith(":0"))).toBe(false);
  });
  it("désordre : payment_intent.canceled puis amount_capturable_updated tardif sur une course en attente -> annulée, jamais remise au pool", async () => {
    const c = await mkClient("c");
    const { o, f } = await finalized(c);
    expect((await send("payment_intent.canceled", { id: o.paymentIntentId })).status).toBe(200);
    expect((await db().collection("bookings").doc(f.bookingId).get()).data()).toMatchObject({ status: "cancelled", paymentStatus: "released" });
    expect((await send("payment_intent.amount_capturable_updated", { id: o.paymentIntentId, amount: 7600 })).status).toBe(200);
    expect((await db().collection("bookings").doc(f.bookingId).get()).data()).toMatchObject({ status: "cancelled", paymentStatus: "released" });
    expect((await db().collection("ridePool").doc(f.bookingId).get()).exists).toBe(false);
    // Le client de l'appli est prévenu une seule fois de l'annulation venue de Stripe.
    expect((await pushIds()).filter((k) => k === `ride_cancelled:${f.bookingId}:0`).length).toBeLessThanOrEqual(1);
  });
  it("frais d'annulation encaissés : succeeded rejoué deux fois, puis canceled tardif -> montant stable, jamais « completed », aucun avis", async () => {
    const c = await mkClient("c");
    const { o, f } = await finalized(c);
    await db().collection("bookings").doc(f.bookingId).update({ driverId: "drv1", status: "assigned", driverAcceptedAt: Timestamp.fromMillis(Date.now() - 8 * 60_000), rideKind: "immediate" });
    await seedDriver("drv1");
    const r = await cancelRoute(jsonRequest("/x", { token: c.token, body: { expectedFeeCents: 1000 } }), { params: { id: f.bookingId } });
    expect(r.status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await send("payment_intent.succeeded", { id: o.paymentIntentId, amount_received: 1000 })).status).toBe(200);
    await send("payment_intent.amount_capturable_updated", { id: o.paymentIntentId, amount: 7600 });
    const b = (await db().collection("bookings").doc(f.bookingId).get()).data()!;
    expect(b).toMatchObject({ status: "cancelled", paymentStatus: "captured", amountCaptured: 10 });
    expect(b.reviewRequestEmailSentAt).toBeUndefined();
    expect(stripeMock.paymentIntents.capture).toHaveBeenCalledTimes(1);
  });
});
