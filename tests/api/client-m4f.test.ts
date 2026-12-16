// Lot M4f (SENSIBLE) : avis Google par variable, reçu, « Recommander » (référence rideId du devis), notes hostiles.
// Stripe et Google simulés ; émulateurs Firestore/Auth demo-izymoto.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  customers: { create: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), capture: vi.fn() },
  webhooks: { constructEvent: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn() }; } }));

import { GET as getConfig } from "@/app/api/client/config/route";
import { POST as quoteRoute } from "@/app/api/client/quote/route";
import { GET as receiptRoute } from "@/app/api/client/rides/[id]/receipt/route";
import { POST as ratingRoute } from "@/app/api/client/rides/[id]/rating/route";
import { resetReceiptCacheForTests } from "@/lib/client/receipt";
import { googleReviewUrl, resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { resetMapsCachesForTests } from "@/lib/client/mapsCache";
import { resetRateMemoryForTests } from "@/lib/client/rateLimit";
import { futureParisDate, jsonRequest, resetEmulators } from "./helpers";
import { db, installGoogleMock, mkClient, PLACES, routesOk, seedBooking, seedDriver, warmPlacesCache, type TestClient } from "./client-helpers";

let google: ReturnType<typeof installGoogleMock>;
const MIN = 60_000;
const ts = (ms: number) => Timestamp.fromMillis(ms);

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  resetReceiptCacheForTests();
  resetMapsCachesForTests();
  resetRateMemoryForTests();
  vi.clearAllMocks();
  process.env.GOOGLE_ROUTES_API_KEY = "cle-routes-factice";
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "cle-maps-factice";
  delete process.env.GOOGLE_REVIEW_URL;
  warmPlacesCache();
  google = installGoogleMock(() => routesOk());
});
afterEach(() => {
  google.restore();
  delete process.env.GOOGLE_ROUTES_API_KEY;
  delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
  delete process.env.GOOGLE_REVIEW_URL;
});

const call = (route: any, c: TestClient | null, opts: { body?: unknown; method?: string; id?: string } = {}) =>
  route(jsonRequest("/api/client/x", { token: c?.token, body: opts.body, method: opts.method ?? "POST" }), opts.id ? { params: { id: opts.id } } : undefined);
const json = (r: Response) => r.json();

describe("avis Google (variable GOOGLE_REVIEW_URL)", () => {
  it("lecteur strict : https seulement, sans identifiants ni fragment ni espace", () => {
    expect(googleReviewUrl("https://g.page/r/abc/review")).toBe("https://g.page/r/abc/review");
    expect(googleReviewUrl("https://search.google.com/local/writereview?placeid=ChIJabc")).toBe("https://search.google.com/local/writereview?placeid=ChIJabc");
    expect(googleReviewUrl("https://maps.app.goo.gl/abc")).toBe("https://maps.app.goo.gl/abc");
    for (const bad of ["https://evil.example/r/x", "https://g.page.evil.example/x", "https://g.page:8443/x", "https://www.google.com/x"]) expect(googleReviewUrl(bad), bad).toBeNull();
    for (const bad of [undefined, "", "   ", "http://g.page/r/abc", "javascript:alert(1)", "https://u:p@g.page/x", "https://g.page/x#frag", "https://g.page/ x", "ftp://g.page/x", "https://localhost/x", "pas une url", `https://g.page/${"a".repeat(300)}`]) {
      expect(googleReviewUrl(bad as any)).toBeNull();
    }
  });
  it("config : null sans variable, l'URL avec", async () => {
    const c = await mkClient("c");
    expect((await json(await call(getConfig, c, { method: "GET" }))).googleReviewUrl).toBeNull();
    process.env.GOOGLE_REVIEW_URL = "https://g.page/r/Cabc/review";
    expect((await json(await call(getConfig, c, { method: "GET" }))).googleReviewUrl).toBe("https://g.page/r/Cabc/review");
    process.env.GOOGLE_REVIEW_URL = "http://g.page/r/Cabc/review";
    expect((await json(await call(getConfig, c, { method: "GET" }))).googleReviewUrl).toBeNull();
  });
  it("note : invitation seulement à 5 étoiles ET variable valide", async () => {
    const c = await mkClient("c");
    for (const id of ["r1", "r2", "r3"]) await seedBooking(id, { userId: c.uid, status: "completed", paymentStatus: "captured" });
    const rate = (id: string, stars: number) => call(ratingRoute, c, { id, body: { stars } });
    expect(await json(await rate("r1", 5))).toEqual({ rated: true, stars: 5, suggestGoogleReview: false, googleReviewUrl: null });
    process.env.GOOGLE_REVIEW_URL = "https://g.page/r/Cabc/review";
    expect(await json(await rate("r2", 5))).toEqual({ rated: true, stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/r/Cabc/review" });
    expect(await json(await rate("r3", 4))).toEqual({ rated: true, stars: 4, suggestGoogleReview: false, googleReviewUrl: null });
  });
  it("note hostile : course d'un autre compte, non terminée, identifiant forgé, corps invalide", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await seedBooking("done", { userId: a.uid, status: "completed", paymentStatus: "captured" });
    await seedBooking("busy", { userId: b.uid });
    expect((await call(ratingRoute, b, { id: "done", body: { stars: 5 } })).status).toBe(404);
    expect((await db().collection("ratings").doc("done").get()).exists).toBe(false);
    const busy = await call(ratingRoute, b, { id: "busy", body: { stars: 5 } });
    expect(busy.status).toBe(409);
    expect((await busy.json()).code).toBe("not_completed");
    expect((await call(ratingRoute, a, { id: "../done", body: { stars: 5 } })).status).toBe(404);
    for (const body of [{ stars: 0 }, { stars: 6 }, { stars: 4.5 }, { stars: "5" }, { stars: 5, comment: "x".repeat(501) }, { stars: 5, comment: 3 }]) {
      expect((await call(ratingRoute, a, { id: "done", body })).status).toBe(400);
    }
    expect((await call(ratingRoute, null, { id: "done", body: { stars: 5 } })).status).toBe(401);
  });
});

describe("reçu", () => {
  const completed = (c: TestClient, over: Record<string, unknown> = {}) =>
    seedBooking("ride1", { userId: c.uid, driverId: "drv1", status: "completed", paymentStatus: "captured", paymentId: "pi_abc123", amountCaptured: 96, prix: 96, driverCompletedAt: ts(Date.now() - MIN), ...over });
  const card = { brand: "visa", last4: "4242" };
  beforeEach(() => stripeMock.paymentIntents.retrieve.mockResolvedValue({ payment_method: { card } }));

  it("course terminée payée : montant, carte, prénom du chauffeur seulement, mentions Izymoto", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    await completed(c);
    const r = await call(receiptRoute, c, { id: "ride1", method: "GET" });
    expect(r.status).toBe(200);
    const j = await json(r);
    expect(j).toMatchObject({
      rideId: "ride1", reservationId: "CMD-TEST", kind: "ride", amountCents: 9600, currency: "EUR",
      paymentMethod: { kind: "card", brand: "visa", last4: "4242" }, driverFirstName: "Karim",
      issuer: { name: "Izymoto", address: "25 Rue de Ponthieu, 75008 Paris", email: "contact@izymoto.com" },
    });
    const text = JSON.stringify(j);
    for (const leak of ["Bensalah", "+33698765432", "AB-123-CD", "drv1", "pi_abc123", c.uid]) expect(text).not.toContain(leak);
    expect(stripeMock.paymentIntents.retrieve).toHaveBeenCalledWith("pi_abc123", { expand: ["payment_method"] });
  });
  it("Stripe indisponible ou réponse étrange : reçu sans détail de carte", async () => {
    const c = await mkClient("c");
    await completed(c);
    stripeMock.paymentIntents.retrieve.mockRejectedValueOnce(new Error("boom"));
    expect((await json(await call(receiptRoute, c, { id: "ride1", method: "GET" }))).paymentMethod).toEqual({ kind: "card", brand: null, last4: null });
    stripeMock.paymentIntents.retrieve.mockResolvedValueOnce({ payment_method: { card: { brand: "<script>", last4: "12345" } } });
    expect((await json(await call(receiptRoute, c, { id: "ride1", method: "GET" }))).paymentMethod).toEqual({ kind: "card", brand: null, last4: null });
  });
  it("carte : lecture Stripe mémorisée 10 min (marque et 4 chiffres seulement) ; échec journalisé par code, sans identifiant", async () => {
    const c = await mkClient("c");
    await completed(c);
    await call(receiptRoute, c, { id: "ride1", method: "GET" });
    await call(receiptRoute, c, { id: "ride1", method: "GET" });
    expect(stripeMock.paymentIntents.retrieve).toHaveBeenCalledTimes(1);
    resetReceiptCacheForTests();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    stripeMock.paymentIntents.retrieve.mockRejectedValueOnce(Object.assign(new Error("secret pi_abc123"), { code: "rate_limit" }));
    const r = await json(await call(receiptRoute, c, { id: "ride1", method: "GET" }));
    expect(r.paymentMethod).toEqual({ kind: "card", brand: null, last4: null });
    const logged = spy.mock.calls.flat().join(" ");
    expect(logged).toContain("rate_limit");
    expect(logged).not.toMatch(/pi_abc123|secret/);
    spy.mockRestore();
  });
  it("Stripe sans réponse : reçu sans carte après 5 s", async () => {
    const c = await mkClient("c");
    await completed(c);
    stripeMock.paymentIntents.retrieve.mockReturnValueOnce(new Promise(() => undefined));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t0 = Date.now();
    const r = await json(await call(receiptRoute, c, { id: "ride1", method: "GET" }));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(4900);
    expect(r.paymentMethod).toEqual({ kind: "card", brand: null, last4: null });
    spy.mockRestore();
  }, 20_000);
  it("portefeuille et entreprise : sans appel Stripe", async () => {
    const c = await mkClient("c");
    await completed(c, { paymentStatus: "paid_wallet", paymentMethod: "wallet", amountCaptured: null });
    expect((await json(await call(receiptRoute, c, { id: "ride1", method: "GET" }))).paymentMethod.kind).toBe("wallet");
    await db().collection("bookings").doc("ride1").update({ paidBy: "company" });
    expect((await json(await call(receiptRoute, c, { id: "ride1", method: "GET" }))).paymentMethod.kind).toBe("company");
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
  });
  it("annulée avec frais encaissés : reçu des frais ; sans frais ou non encaissés : 409", async () => {
    const c = await mkClient("c");
    await seedBooking("fee", { userId: c.uid, status: "cancelled", paymentStatus: "captured", paymentId: "pi_fee1", cancellation: { by: "client", at: ts(Date.now()), feeCents: 1000, rule: "immediate_after_grace", paymentOutcome: "captured" } });
    const j = await json(await call(receiptRoute, c, { id: "fee", method: "GET" }));
    expect(j).toMatchObject({ kind: "cancellation_fee", amountCents: 1000, driverFirstName: null });
    await seedBooking("free", { userId: c.uid, status: "cancelled", paymentStatus: "released", cancellation: { by: "client", at: ts(Date.now()), feeCents: 0, paymentOutcome: "released" } });
    await seedBooking("fail", { userId: c.uid, status: "cancelled", cancellation: { by: "client", at: ts(Date.now()), feeCents: 1000, paymentOutcome: "failed" } });
    for (const id of ["free", "fail"]) {
      const r = await call(receiptRoute, c, { id, method: "GET" });
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe("receipt_unavailable");
    }
  });
  it("hostile : autre compte, course en cours, terminée non payée, devis, identifiant forgé, sans jeton", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await completed(a);
    await seedBooking("busy", { userId: a.uid });
    await seedBooking("unpaid", { userId: a.uid, status: "completed", paymentStatus: "authorized" });
    await seedBooking("dev", { userId: a.uid, status: "devis" });
    const other = await call(receiptRoute, b, { id: "ride1", method: "GET" });
    expect(other.status).toBe(404);
    expect((await other.json()).code).toBe("not_found");
    expect((await call(receiptRoute, b, { id: "inconnue", method: "GET" })).status).toBe(404);
    expect((await call(receiptRoute, a, { id: "dev", method: "GET" })).status).toBe(404);
    expect((await call(receiptRoute, a, { id: "../ride1", method: "GET" })).status).toBe(404);
    for (const id of ["busy", "unpaid"]) expect((await call(receiptRoute, a, { id, method: "GET" })).status).toBe(409);
    expect((await call(receiptRoute, null, { id: "ride1", method: "GET" })).status).toBe(401);
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
  });
});

describe("Recommander : référence { rideId, point } du devis", () => {
  const day = futureParisDate([1, 2, 3, 4], "14:00");
  const quote = (c: TestClient | null, depart: unknown, arrivee: unknown) => call(quoteRoute, c, { body: { depart, arrivee, when: { mode: "later", at: day } } });
  const coords = (p: { lat: number; lng: number }) => ({ lat: p.lat, lng: p.lng });
  const past = (c: TestClient, id = "old", over: Record<string, unknown> = {}) =>
    seedBooking(id, { userId: c.uid, status: "completed", depart: PLACES.rivoli.address, arrivee: PLACES.orly.address, departCoords: coords(PLACES.rivoli), arriveeCoords: coords(PLACES.orly), ...over });

  it("course passée du compte : le devis relit adresse et coordonnées de la course (même prix qu'avec les lieux)", async () => {
    const c = await mkClient("c");
    await past(c);
    const viaRide = await json(await quote(c, { rideId: "old", point: "depart" }, { rideId: "old", point: "arrivee" }));
    const viaPlaces = await json(await quote(c, { placeId: PLACES.rivoli.placeId }, { placeId: PLACES.orly.placeId }));
    expect(viaRide.depart).toEqual({ address: PLACES.rivoli.address, lat: PLACES.rivoli.lat, lng: PLACES.rivoli.lng });
    expect(viaRide.arrivee.address).toBe(PLACES.orly.address);
    expect(viaRide.price.totalCents).toBe(viaPlaces.price.totalCents);
    const q = (await db().collection("clientQuotes").doc(viaRide.quoteId).get()).data()!;
    expect(q.uid).toBe(c.uid);
  });
  it("course annulée aussi ; départ d'une course et arrivée d'un lieu : mélange accepté", async () => {
    const c = await mkClient("c");
    await past(c, "can", { status: "cancelled" });
    const r = await quote(c, { rideId: "can", point: "depart" }, { placeId: PLACES.gareNord.placeId });
    expect(r.status).toBe(200);
  });
  it("hostile : course d'un autre compte, en cours, devis, inconnue ou forgée : 404 identiques", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await past(a);
    await seedBooking("busy", { userId: b.uid, departCoords: coords(PLACES.rivoli), arriveeCoords: coords(PLACES.orly) });
    await seedBooking("dev", { userId: b.uid, status: "devis", departCoords: coords(PLACES.rivoli), arriveeCoords: coords(PLACES.orly) });
    const seen = new Set<string>();
    for (const id of ["old", "busy", "dev", "inconnue"]) {
      const r = await quote(b, { rideId: id, point: "depart" }, { placeId: PLACES.orly.placeId });
      expect(r.status).toBe(404);
      seen.add(JSON.stringify(await r.json()));
    }
    expect(seen.size).toBe(1);
    expect((await db().collection("clientQuotes").get()).size).toBe(0);
  });
  it("course sans coordonnées valides ou sans adresse : 404 ; mêmes contrôles de zone que le devis", async () => {
    const c = await mkClient("c");
    await past(c, "nocoords", { departCoords: null });
    await past(c, "badcoords", { departCoords: { lat: 200, lng: 0 } });
    await past(c, "noaddr", { depart: "" });
    for (const id of ["nocoords", "badcoords", "noaddr"]) expect((await quote(c, { rideId: id, point: "depart" }, { placeId: PLACES.orly.placeId })).status).toBe(404);
    // Coordonnées incohérentes avec l'adresse : refus par le contrôle de cohérence (pas de confiance aveugle).
    await past(c, "mismatch", { departCoords: coords(PLACES.disney) });
    const r = await quote(c, { rideId: "mismatch", point: "depart" }, { placeId: PLACES.orly.placeId });
    expect(r.status).toBe(400);
    expect((await r.json()).code).toBe("address_mismatch");
  });
  it("forme stricte : point inconnu, clés en trop, mélange avec placeId, rideId non texte -> 400 invalid_address", async () => {
    const c = await mkClient("c");
    await past(c);
    const dest = { placeId: PLACES.orly.placeId };
    for (const bad of [
      { rideId: "old" }, { rideId: "old", point: "autre" }, { rideId: "old", point: "depart", uid: "x" },
      { rideId: "old", point: "depart", placeId: PLACES.rivoli.placeId }, { rideId: 5, point: "depart" }, { rideId: "a/b", point: "depart" }, { rideId: "", point: "depart" },
    ]) {
      const r = await quote(c, bad, dest);
      expect(r.status).toBe(400);
      expect((await r.json()).code).toBe("invalid_address");
    }
  });
  it("sans jeton : 401", async () => {
    expect((await quote(null, { rideId: "old", point: "depart" }, { placeId: PLACES.orly.placeId })).status).toBe(401);
  });
});

describe("D-036 : fenêtre minimale", () => {
  it("windowSize inférieur à 20 refusé : la valeur par défaut est conservée", async () => {
    const { sanitizePricingConfig } = await import("@/lib/client/pricingConfig");
    expect(sanitizePricingConfig({ ratings: { windowSize: 19 } }).ratings.windowSize).toBe(50);
    expect(sanitizePricingConfig({ ratings: { windowSize: 20 } }).ratings.windowSize).toBe(20);
  });
});
