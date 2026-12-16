// Lot M4a (SENSIBLE) — QA hostile : comptes exclus, configuration admin, limites de débit, adresses, cache Google.
// Google simulé par interception de fetch ; Stripe simulé ; émulateurs Firestore/Auth demo-izymoto.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FieldValue, Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  customers: { create: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), capture: vi.fn() },
  setupIntents: { create: vi.fn(), retrieve: vi.fn() },
  ephemeralKeys: { create: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn() }; } }));

import { GET as getConfig } from "@/app/api/client/config/route";
import { POST as autocompleteRoute } from "@/app/api/client/places/autocomplete/route";
import { POST as detailsRoute } from "@/app/api/client/places/details/route";
import { GET as reverseRoute } from "@/app/api/client/places/reverse/route";
import { POST as quoteRoute } from "@/app/api/client/quote/route";
import { POST as orderRoute } from "@/app/api/client/orders/route";
import { POST as finalizeRoute } from "@/app/api/client/orders/[id]/finalize/route";
import { GET as listRoute } from "@/app/api/client/rides/route";
import { GET as detailRoute } from "@/app/api/client/rides/[id]/route";
import { GET as previewRoute, POST as cancelRoute } from "@/app/api/client/rides/[id]/cancel/route";
import { POST as shareRoute, DELETE as unshareRoute } from "@/app/api/client/rides/[id]/share/route";
import { POST as ratingRoute } from "@/app/api/client/rides/[id]/rating/route";
import { GET as placesGet, POST as placesPost } from "@/app/api/client/saved-places/route";
import { PUT as placePut, DELETE as placeDelete } from "@/app/api/client/saved-places/[id]/route";
import { GET as adminGet, PUT as adminPut } from "@/app/api/admin/settings/pricing/route";
import { getAdminAuth } from "@/lib/firebase/admin-server";
import { TtlCache, resetMapsCachesForTests } from "@/lib/client/mapsCache";
import { resetPricingConfigCache, sanitizePricingConfig, validatePricingPatch, DEFAULT_PRICING_CONFIG } from "@/lib/client/pricingConfig";
import { consumeRate, resetRateMemoryForTests } from "@/lib/client/rateLimit";
import { futureParisDate, jsonRequest, resetEmulators } from "./helpers";
import { db, installGoogleMock, mkClient, PLACES, POLY, registerPlace, routesOk, seedDriver, type TestClient } from "./client-helpers";
import { freezeClock, rawRequest, unfreezeClock } from "./client-hostile-helpers";

let google: ReturnType<typeof installGoogleMock>;
let handler: Parameters<typeof installGoogleMock>[0];

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  resetMapsCachesForTests();
  resetRateMemoryForTests();
  vi.clearAllMocks();
  process.env.GOOGLE_ROUTES_API_KEY = "cle-routes-factice";
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "cle-maps-factice";
  handler = () => routesOk();
  google = installGoogleMock((c, i) => handler(c, i));
});
afterEach(() => {
  google.restore();
  delete process.env.GOOGLE_ROUTES_API_KEY;
  delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
});

const resetRates = async () => {
  const s = await db().collection("clientRateLimits").get();
  await Promise.all(s.docs.map((d) => d.ref.delete()));
  resetRateMemoryForTests();
};
const call = (route: any, c: { token: string } | null, body?: unknown, method = "POST", params?: any) =>
  route(jsonRequest("/api/client/x", { token: c?.token, body, method }), params ? { params } : undefined);
const day = futureParisDate([1, 2, 3, 4], "14:00", 1);

// ============================================================================ COMPTES EXCLUS

describe("comptes exclus et jetons : toutes les routes de l'appli Client", () => {
  const fake = { id: "card_pi_x" };
  const ROUTES: Array<[string, (c: { token: string } | null, token?: string) => Promise<Response>]> = [
    ["GET config", (c) => call(getConfig, c, undefined, "GET")],
    ["POST autocomplete", (c) => call(autocompleteRoute, c, { input: "12 rue", sessionToken: "session-abcdef12" })],
    ["POST details", (c) => call(detailsRoute, c, { placeId: "ChIJabcdefghij1", sessionToken: "session-abcdef12" })],
    ["GET reverse", (c) => reverseRoute(jsonRequest("/api/client/places/reverse?lat=48.85&lng=2.35", { token: c?.token, method: "GET" }))],
    ["POST quote", (c) => call(quoteRoute, c, { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: day } })],
    ["POST orders", (c) => call(orderRoute, c, { quoteId: "2f6c1d0e-0000-4000-8000-000000000000" })],
    ["POST finalize", (c) => call(finalizeRoute, c, undefined, "POST", { id: "2f6c1d0e-0000-4000-8000-000000000000" })],
    ["GET rides", (c) => listRoute(jsonRequest("/api/client/rides?scope=past", { token: c?.token, method: "GET" }))],
    ["GET ride", (c) => call(detailRoute, c, undefined, "GET", fake)],
    ["GET cancel", (c) => call(previewRoute, c, undefined, "GET", fake)],
    ["POST cancel", (c) => call(cancelRoute, c, {}, "POST", fake)],
    ["POST share", (c) => call(shareRoute, c, {}, "POST", fake)],
    ["DELETE share", (c) => call(unshareRoute, c, undefined, "DELETE", fake)],
    ["POST rating", (c) => call(ratingRoute, c, { stars: 5 }, "POST", fake)],
    ["GET saved-places", (c) => call(placesGet, c, undefined, "GET")],
    ["POST saved-places", (c) => call(placesPost, c, { kind: "other", label: "L", address: "a", lat: 1, lng: 2 })],
    ["PUT saved-places", (c) => call(placePut, c, { kind: "other", label: "L", address: "a", lat: 1, lng: 2 }, "PUT", { id: "abc" })],
    ["DELETE saved-places", (c) => call(placeDelete, c, undefined, "DELETE", { id: "abc" })],
  ];
  const sideEffects = async () => {
    const out: Record<string, number> = {};
    for (const col of ["clientRateLimits", "clientQuotes", "bookings", "ratings", "rideShares", "stripeCustomers"]) out[col] = (await db().collection(col).get()).size;
    out.savedPlaces = (await db().collectionGroup("savedPlaces").get()).size;
    return out;
  };
  const noEffect = async () => {
    expect(await sideEffects()).toEqual({ clientRateLimits: 0, clientQuotes: 0, bookings: 0, ratings: 0, rideShares: 0, stripeCustomers: 0, savedPlaces: 0 });
    expect(google.calls).toHaveLength(0);
    expect(stripeMock.customers.create).not.toHaveBeenCalled();
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();
  };

  it("sans jeton, jeton invalide, schéma erroné, jeton vide : 401 partout, aucun effet", async () => {
    for (const [name, run] of ROUTES) {
      expect((await run(null)).status, `${name} sans jeton`).toBe(401);
      expect((await run({ token: "jeton.invalide.xyz" })).status, `${name} invalide`).toBe(401);
      expect((await run({ token: "" })).status, `${name} vide`).toBe(401);
    }
    const basic = await getConfig(new Request("http://localhost/x", { headers: { authorization: "Basic dXNlcjpwYXNz" } }));
    expect(basic.status).toBe(401);
    const empty = await getConfig(new Request("http://localhost/x", { headers: { authorization: "Bearer " } }));
    expect(empty.status).toBe(401);
    await noEffect();
  });
  it.each([
    ["administrateur", { isAdmin: true }, null],
    ["administrateur et candidat refusé", { isAdmin: true }, { status: "rejected" }],
    ["chauffeur actif", {}, { status: "active" }],
    ["chauffeur en attente", {}, { status: "pending" }],
    ["chauffeur suspendu", {}, { status: "suspended" }],
    ["fiche sans statut", {}, { status: undefined }],
    ["statut inconnu", {}, { status: "banni" }],
    ["statut « REJECTED » en majuscules", {}, { status: "REJECTED" }],
    ["statut avec espace", {}, { status: "rejected " }],
  ])("%s -> 403 not_client sur toutes les routes, aucun effet de bord", async (_n, user, driver) => {
    const c = await mkClient("x", user as any);
    if (driver) {
      const noStatus = "status" in (driver as object) && (driver as any).status === undefined;
      await seedDriver(c.uid, noStatus ? {} : (driver as any));
      if (noStatus) await db().collection("drivers").doc(c.uid).update({ status: FieldValue.delete() });
    }
    for (const [name, run] of ROUTES) {
      const r = await run(c);
      expect(r.status, name).toBe(403);
      expect((await r.json()).code, name).toBe("not_client");
    }
    await noEffect();
  });
  it.each(["rejected", "deleted"])("candidat « %s » : jamais 401 ni 403 (peut être client)", async (status) => {
    const c = await mkClient("x");
    await seedDriver(c.uid, { status });
    for (const [name, run] of ROUTES) {
      await resetRates();
      const r = await run(c);
      expect([401, 403], name).not.toContain(r.status);
    }
  });
  it("profil avec role « driver » mais sans fiche chauffeur, ou sans profil : autorisé comme client", async () => {
    const withRole = await mkClient("r", { role: "driver" });
    expect((await call(getConfig, withRole, undefined, "GET")).status).toBe(200);
    const noDoc = await mkClient("n");
    await db().collection("users").doc(noDoc.uid).delete();
    expect((await call(getConfig, noDoc, undefined, "GET")).status).toBe(200);
  });
  it("compte supprimé, désactivé ou session révoquée : 401, pas 500", async () => {
    const del = await mkClient("del");
    await getAdminAuth().deleteUser(del.uid);
    expect((await call(getConfig, del, undefined, "GET")).status).toBe(401);
    const off = await mkClient("off");
    await getAdminAuth().updateUser(off.uid, { disabled: true });
    expect((await call(getConfig, off, undefined, "GET")).status).toBe(401);
    const rev = await mkClient("rev");
    expect((await call(getConfig, rev, undefined, "GET")).status).toBe(200);
    await new Promise((r) => setTimeout(r, 1100));
    await getAdminAuth().revokeRefreshTokens(rev.uid);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await call(getConfig, rev, undefined, "GET")).status).toBe(401);
  });
  it("uid, userId, companyId, driverId et rôle injectés (corps, paramètres, en-têtes) : le compte reste celui du jeton", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await db().collection("bookings").doc("bk-b").set({ userId: b.uid, status: "completed", paymentStatus: "captured", prix: 10 });
    const h = { "x-user-id": b.uid, "x-uid": b.uid, "x-company-id": "coB", "x-forwarded-user": b.uid };
    const r = await listRoute(jsonRequest(`/api/client/rides?scope=past&uid=${b.uid}&userId=${b.uid}&companyId=coB`, { token: a.token, method: "GET", headers: h }));
    expect((await r.json()).rides).toEqual([]);
    const d = await detailRoute(jsonRequest(`/api/client/rides/bk-b?uid=${b.uid}`, { token: a.token, method: "GET", headers: h }), { params: { id: "bk-b" } });
    expect(d.status).toBe(404);
    const q = await quoteRoute(jsonRequest("/api/client/quote", { token: a.token, headers: h, body: { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: day }, uid: b.uid, userId: b.uid, companyId: "coB", isAdmin: true } }));
    const stored = (await db().collection("clientQuotes").doc((await q.json()).quoteId).get()).data()!;
    expect(stored.uid).toBe(a.uid);
  });
});

// ============================================================================ CONFIGURATION ADMIN

describe("configuration de prix : accès, validation, journal, prise en compte", () => {
  const put = async (token: string | undefined, body: unknown) => {
    try {
      return await adminPut(jsonRequest("/api/admin/settings/pricing", { method: "PUT", token, body }));
    } catch {
      return new Response("{}", { status: 500 });
    }
  };
  const putRaw = async (token: string, raw: string) => {
    try {
      return await adminPut(rawRequest("/api/admin/settings/pricing", { method: "PUT", token, raw }));
    } catch {
      return new Response("{}", { status: 500 });
    }
  };
  const logs = async () => (await db().collection("auditLogs").where("action", "==", "settings.pricing").get()).docs.map((d) => d.data());
  const stored = async () => (await db().collection("settings").doc("pricing").get()).data();

  it("refus : sans jeton, client, chauffeur actif, administrateur d'entreprise ; aucune écriture, aucun journal", async () => {
    const client = await mkClient("c");
    const driver = await mkClient("d");
    await seedDriver(driver.uid);
    const co = await mkClient("co", { companyId: "coA", companyRole: "admin", isCompanyAdmin: true });
    for (const who of [undefined, client.token, driver.token, co.token, "jeton.invalide"]) {
      const r = await put(who, { longDistanceKm: 100 });
      expect([401, 403], String(who).slice(0, 8)).toContain(r.status);
      const g = await adminGet(jsonRequest("/api/admin/settings/pricing", { method: "GET", token: who }));
      expect([401, 403]).toContain(g.status);
    }
    expect(await stored()).toBeUndefined();
    expect(await logs()).toHaveLength(0);
  });
  it("isAdmin faux ou absent : 403 ; l'admin réel passe", async () => {
    const no = await mkClient("n", { isAdmin: false });
    expect((await put(no.token, { longDistanceKm: 100 })).status).toBe(403);
    const admin = await mkClient("a", { isAdmin: true });
    expect((await put(admin.token, { longDistanceKm: 100 })).status).toBe(200);
  });
  const ABSURD: unknown[] = [
    { priority: { amountCents: -1 } }, { priority: { amountCents: 20_001 } }, { priority: { amountCents: 1e12 } }, { priority: { amountCents: "2000" } }, { priority: { amountCents: 0.5 } },
    { priority: { amountCents: null } }, { priority: { enabled: "false" } }, { priority: { enabled: 0 } }, { priority: null }, { priority: [] }, { priority: "x" }, { priority: { amountCents: 1, extra: 1 } },
    { longDistanceKm: 9 }, { longDistanceKm: 251 }, { longDistanceKm: "80" }, { longDistanceKm: null }, { longDistanceKm: [80] },
    { driverFeeShareRate: 1.01 }, { driverFeeShareRate: -0.01 }, { driverFeeShareRate: "0.8" },
    { cancellation: { immediateFreeMinutes: -1 } }, { cancellation: { immediateFreeMinutes: 121 } }, { cancellation: { immediateFreeMinutes: 1.5 } },
    { cancellation: { immediateFeeCents: 20_001 } }, { cancellation: { scheduledFeePercent: 101 } }, { cancellation: { scheduledFeePercent: -5 } },
    { cancellation: { scheduledFreeHoursBefore: 169 } }, { cancellation: { noShowWaitMinutes: 121 } }, { cancellation: { noShowFeePercent: 100.5 } }, { cancellation: { noShowMinFeeCents: -1 } },
    { cancellation: { inconnu: 1 } }, { cancellation: [] }, { cancellation: null },
    { ratings: { windowSize: 0 } }, { ratings: { windowSize: 19 } }, { ratings: { windowSize: 501 } }, { ratings: { windowSize: 2.5 } }, { ratings: {} , inconnu: true },
    { inconnu: 1 }, { isAdmin: true }, { admin: true }, { $set: { x: 1 } }, { "priority.amountCents": 5 }, {}, [], "texte", 12, null, true,
  ];
  it("valeurs absurdes, mauvais types, clés inconnues, corps non objet -> 400 invalid_settings, rien d'écrit, rien de journalisé", async () => {
    const admin = await mkClient("a", { isAdmin: true });
    for (const body of ABSURD) {
      const r = await put(admin.token, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect((await r.json()).code).toBe("invalid_settings");
    }
    for (const raw of ['{"longDistanceKm":1e999}', '{"priority":{"amountCents":-1e999}}', "{", "", "undefined"]) {
      expect((await putRaw(admin.token, raw)).status, raw).toBe(400);
    }
    expect(await stored()).toBeUndefined();
    expect(await logs()).toHaveLength(0);
  });
  it("bornes acceptées (min et max), fusion partielle sans écraser les autres champs, un journal par modification", async () => {
    const admin = await mkClient("a", { isAdmin: true });
    const ok = await put(admin.token, { priority: { amountCents: 0, enabled: false }, longDistanceKm: 10, driverFeeShareRate: 0, ratings: { windowSize: 20 }, cancellation: { immediateFreeMinutes: 0, scheduledFreeHoursBefore: 0, noShowFeePercent: 0 } });
    expect(ok.status).toBe(200);
    expect((await put(admin.token, { priority: { amountCents: 20_000 }, longDistanceKm: 250, driverFeeShareRate: 1, ratings: { windowSize: 500 }, cancellation: { scheduledFeePercent: 100, immediateFeeCents: 20_000, noShowWaitMinutes: 120 } })).status).toBe(200);
    const cfg = (await json(await adminGet(jsonRequest("/x", { method: "GET", token: admin.token })))).config;
    expect(cfg.priority).toEqual({ enabled: false, amountCents: 20_000 });
    expect(cfg.cancellation).toMatchObject({ immediateFreeMinutes: 0, noShowFeePercent: 0, scheduledFeePercent: 100, noShowWaitMinutes: 120 });
    expect(cfg.longDistanceKm).toBe(250);
    const l = await logs();
    expect(l).toHaveLength(2);
    expect(new Set(l.map((x) => x.actorUid))).toEqual(new Set([admin.uid]));
    expect(l.every((x) => x.at instanceof Timestamp)).toBe(true);
  });
  it("deux modifications simultanées de groupes différents : les deux sont appliquées", async () => {
    const admin = await mkClient("a", { isAdmin: true });
    const rs = await Promise.all([put(admin.token, { priority: { amountCents: 3000 } }), put(admin.token, { cancellation: { immediateFeeCents: 1500 } }), put(admin.token, { longDistanceKm: 90 })]);
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    const s = (await stored())!;
    expect(s.priority.amountCents).toBe(3000);
    expect(s.cancellation.immediateFeeCents).toBe(1500);
    expect(s.longDistanceKm).toBe(90);
  });
  it("prise en compte immédiate par le devis et par la configuration de l'appli", async () => {
    const admin = await mkClient("a", { isAdmin: true });
    const c = await mkClient("c");
    const quoteNow = async () => (await call(quoteRoute, c, { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "now" } })).json();
    const before = await quoteNow();
    expect((await put(admin.token, { priority: { amountCents: 4500 } })).status).toBe(200);
    const after = await quoteNow();
    expect(after.price.totalCents - before.price.totalCents).toBe(2500);
    expect((await json(await call(getConfig, c, undefined, "GET"))).priority.amountCents).toBe(4500);
  });
  it("document de configuration corrompu à la main : retour champ par champ aux valeurs par défaut, devis toujours possible", async () => {
    await db().collection("settings").doc("pricing").set({
      priority: { amountCents: 1e12, enabled: "oui" }, longDistanceKm: 0, driverFeeShareRate: 5, ratings: { windowSize: -4 },
      cancellation: { immediateFreeMinutes: "x", immediateFeeCents: -1, scheduledFeePercent: 500, noShowWaitMinutes: null, noShowFeePercent: NaN, noShowMinFeeCents: 1.5 },
    });
    const c = await mkClient("c");
    const j = await json(await call(getConfig, c, undefined, "GET"));
    expect(j.priority).toEqual(DEFAULT_PRICING_CONFIG.priority);
    expect(j.longDistanceKm).toBe(80);
    expect(j.cancellation).toEqual(DEFAULT_PRICING_CONFIG.cancellation);
    expect(j.ratings.windowSize).toBe(50);
    expect((await call(quoteRoute, c, { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: day } })).status).toBe(200);
    expect(sanitizePricingConfig(null)).toEqual(DEFAULT_PRICING_CONFIG);
    expect(sanitizePricingConfig("x")).toEqual(DEFAULT_PRICING_CONFIG);
    expect(sanitizePricingConfig([1])).toEqual(DEFAULT_PRICING_CONFIG);
  });
  it("validation : les noms réservés de JavaScript (constructor, toString, hasOwnProperty, valueOf, __proto__) sont des clés inconnues", () => {
    for (const key of ["constructor", "toString", "hasOwnProperty", "valueOf", "__proto__"]) {
      expect(validatePricingPatch(JSON.parse(`{"${key}":{}}`)).ok, key).toBe(false);
    }
  });
  it("validation : { \"constructor\": { \"a\": 1 } } et { \"toString\": {} } -> 400, rien écrit dans settings/pricing", async () => {
    const admin = await mkClient("a", { isAdmin: true });
    const r1 = await putRaw(admin.token, '{"constructor":{"a":1}}');
    const r2 = await putRaw(admin.token, '{"toString":{}}');
    expect(r1.status).toBe(400);
    expect(r2.status).toBe(400);
    expect(await stored()).toBeUndefined();
  });
  it("journal : la modification est journalisée avec les valeurs avant et après", async () => {
    const admin = await mkClient("a", { isAdmin: true });
    await put(admin.token, { priority: { amountCents: 3300 } });
    const l = await logs();
    expect(l[0].details.before.priority).toBeNull();
    expect(l[0].details.after.priority.amountCents).toBe(3300);
    await put(admin.token, { priority: { amountCents: 4400 } });
    const l2 = (await logs()).map((x: any) => x.details).find((d: any) => d.after.priority.amountCents === 4400);
    expect(l2.before.priority.amountCents).toBe(3300);
  });
});
const json = async (r: Response) => r.json();

// ============================================================================ LIMITES DE DÉBIT

describe("limites de débit", () => {
  // Horloge figée (légèrement en avance sur l'émulateur) : aucun changement de fenêtre en cours de test.
  beforeEach(() => {
    freezeClock(Date.now() + 2000);
  });
  afterEach(() => unfreezeClock());
  const fake = { id: "inconnu" };
  type Case = [string, number, (c: TestClient) => Promise<Response>];
  const CASES: Case[] = [
    ["quote", 20, (c) => call(quoteRoute, c, {})],
    ["orders", 10, (c) => call(orderRoute, c, {})],
    ["finalize", 20, (c) => call(finalizeRoute, c, undefined, "POST", { id: "x" })],
    ["cancel (aperçu et annulation)", 10, (c) => call(previewRoute, c, undefined, "GET", fake)],
    ["share", 10, (c) => call(shareRoute, c, {}, "POST", fake)],
    ["rating", 10, (c) => call(ratingRoute, c, { stars: 5 }, "POST", fake)],
    ["saved-places écriture", 30, (c) => call(placeDelete, c, undefined, "DELETE", fake)],
    ["details (mémoire)", 30, (c) => call(detailsRoute, c, {})],
    ["autocomplete (mémoire)", 60, (c) => call(autocompleteRoute, c, {})],
  ];
  it.each(CASES)("%s : %i requêtes passent, la suivante -> 429 avec Retry-After ; un autre compte n'est pas touché", async (_n, max, run) => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    for (let i = 0; i < max; i++) {
      const r = await run(a);
      expect(r.status, `${_n} #${i + 1}`).not.toBe(429);
    }
    const over = await run(a);
    expect(over.status).toBe(429);
    expect((await over.json()).code).toBe("rate_limited");
    const retry = Number(over.headers.get("Retry-After"));
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(60);
    expect((await run(b)).status).not.toBe(429);
  }, 60_000);
  it("lectures (120 par minute) : la 121e -> 429 ; config, liste et détail partagent le même compteur", async () => {
    const a = await mkClient("a");
    for (let i = 0; i < 40; i++) {
      expect((await call(getConfig, a, undefined, "GET")).status).toBe(200);
      expect((await listRoute(jsonRequest("/api/client/rides?scope=past", { token: a.token, method: "GET" }))).status).toBe(200);
      expect((await call(detailRoute, a, undefined, "GET", fake)).status).toBe(404);
    }
    expect((await call(getConfig, a, undefined, "GET")).status).toBe(429);
    expect((await call(detailRoute, a, undefined, "GET", fake)).status).toBe(429);
  }, 60_000);
  it("géocodage inverse et détails d'un lieu partagent le même plafond de 30 par minute", async () => {
    const a = await mkClient("a");
    for (let i = 0; i < 15; i++) {
      await call(detailsRoute, a, {});
      await reverseRoute(jsonRequest("/api/client/places/reverse", { token: a.token, method: "GET" }));
    }
    expect((await reverseRoute(jsonRequest("/api/client/places/reverse", { token: a.token, method: "GET" }))).status).toBe(429);
    expect((await call(detailsRoute, a, {})).status).toBe(429);
  });
  it("requête bloquée : aucun effet (onzième commande -> 429, aucun PaymentIntent)", async () => {
    const a = await mkClient("a");
    const q = await (await call(quoteRoute, a, { depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: day } })).json();
    for (let i = 0; i < 10; i++) await call(orderRoute, a, {});
    stripeMock.paymentIntents.create.mockClear();
    const r = await call(orderRoute, a, { quoteId: q.quoteId });
    expect(r.status).toBe(429);
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled();
    expect((await db().collection("clientQuotes").doc(q.quoteId).get()).data()!.order).toBeNull();
  });
  it("quinze requêtes simultanées pour un plafond de 10 : exactement 10 passent", async () => {
    const a = await mkClient("a");
    const rs = await Promise.all(Array.from({ length: 15 }, () => call(previewRoute, a, undefined, "GET", fake)));
    const statuses = rs.map((r) => r.status);
    expect(statuses.filter((s) => s === 404).length).toBe(10);
    expect(statuses.filter((s) => s === 429).length).toBe(5);
  });
  it("requêtes refusées (401, 403) : ne consomment pas le compteur du compte", async () => {
    const a = await mkClient("a");
    const drv = await mkClient("d");
    await seedDriver(drv.uid);
    for (let i = 0; i < 15; i++) {
      await call(orderRoute, null, {});
      await call(orderRoute, drv, {});
    }
    expect((await db().collection("clientRateLimits").get()).size).toBe(0);
    expect((await call(orderRoute, a, {})).status).not.toBe(429);
  });
  it("compteur par compte et par fenêtre : nouvelle fenêtre = compteur remis à zéro ; enregistrement expirable (TTL)", async () => {
    const W = Math.floor(Date.now() / 60_000) * 60_000 + 3 * 60_000;
    for (let i = 0; i < 5; i++) expect(await consumeRate("u1", "t", 5, W + 1000)).toBeNull();
    const wait = await consumeRate("u1", "t", 5, W + 1000);
    expect(wait).toBe(59);
    expect(await consumeRate("u1", "t", 5, W + 59_999)).toBe(1);
    expect(await consumeRate("u1", "t", 5, W + 60_000)).toBeNull();
    expect(await consumeRate("u2", "t", 5, W + 1000)).toBeNull();
    expect(await consumeRate("u1", "autre", 5, W + 1000)).toBeNull();
    const doc = (await db().collection("clientRateLimits").doc(`u1_t_${W}`).get()).data()!;
    expect(doc.count).toBe(5);
    expect((doc.expiresAt as Timestamp).toMillis()).toBe(W + 120_000);
  });
  it("fenêtre FIXE d'une minute (contrat) : le plafond est rendu à chaque nouvelle minute, jamais plus de 2 × le plafond à cheval sur deux minutes", async () => {
    const W = Math.floor(Date.now() / 60_000) * 60_000 + 7 * 60_000;
    for (let i = 0; i < 10; i++) expect(await consumeRate("burst", "orders", 10, W + 59_990)).toBeNull();
    expect(await consumeRate("burst", "orders", 10, W + 59_995)).not.toBeNull();
    for (let i = 0; i < 10; i++) expect(await consumeRate("burst", "orders", 10, W + 60_010)).toBeNull();
    expect(await consumeRate("burst", "orders", 10, W + 60_020)).not.toBeNull();
  });
});

// ============================================================================ ADRESSES (Google)

describe("recherche d'adresses : entrées hostiles, réponses Google hostiles, clé", () => {
  const ac = (c: TestClient, body: unknown) => call(autocompleteRoute, c, body);
  const det = (c: TestClient, body: unknown) => call(detailsRoute, c, body);
  const AUTO = (n = 1, over: object = {}) => new Response(JSON.stringify({ suggestions: Array.from({ length: n }, (_, i) => ({ placePrediction: { placeId: `ChIJabcdefghij${i}`, text: { text: `${i} Rue A, 75001 Paris, France` }, structuredFormat: { mainText: { text: `${i} Rue A` }, secondaryText: { text: "75001 Paris" } }, ...over } })) }), { status: 200 });
  it("autocomplétion : entrées invalides -> 400 sans appel Google", async () => {
    const c = await mkClient("c");
    const ok = { input: "12 rue", sessionToken: "session-abcdef12" };
    const bad: unknown[] = [
      {}, { ...ok, input: "a" }, { ...ok, input: "  a " }, { ...ok, input: "x".repeat(201) }, { ...ok, input: 12 }, { ...ok, input: ["12 rue"] }, { ...ok, input: { a: 1 } }, { ...ok, input: null },
      { ...ok, sessionToken: "short" }, { ...ok, sessionToken: "a".repeat(65) }, { ...ok, sessionToken: "bad token 123" }, { ...ok, sessionToken: "../../etc/passwd" }, { ...ok, sessionToken: 12345678 }, { ...ok, sessionToken: undefined },
      { ...ok, near: { lat: 91, lng: 2 } }, { ...ok, near: { lat: 48, lng: 181 } }, { ...ok, near: "48,2" }, { ...ok, near: [48, 2] }, { ...ok, near: { lat: "48", lng: "2" } }, { ...ok, near: { lat: 48 } },
    ];
    for (const body of bad) {
      await resetRates();
      expect((await ac(c, body)).status, JSON.stringify(body)?.slice(0, 80)).toBe(400);
    }
    expect(google.calls).toHaveLength(0);
  });
  it("autocomplétion : 200 caractères acceptés, guillemets et sauts de ligne transmis comme du texte, position transmise, clé dans l'en-tête seulement", async () => {
    handler = () => AUTO();
    const c = await mkClient("c");
    const nasty = `"; DROP\n{"x":1} \\u0000 <b>`;
    expect((await ac(c, { input: `  ${nasty}  `, sessionToken: "session-abcdef12", near: { lat: 45.5, lng: 4.5 } })).status).toBe(200);
    expect((await ac(c, { input: "x".repeat(200), sessionToken: "session-abcdef12" })).status).toBe(200);
    const g = google.calls[0];
    expect(g.body.input).toBe(nasty);
    expect(g.body.sessionToken).toBe("session-abcdef12");
    expect(g.body.locationBias.circle.center).toEqual({ latitude: 45.5, longitude: 4.5 });
    expect(g.body.includedRegionCodes).toEqual(["fr"]);
    expect(g.url).not.toContain("cle-");
    expect((g.init.headers as any)["x-goog-api-key"]).toBe("cle-maps-factice");
    expect(JSON.stringify(g.body)).not.toContain("cle-");
  });
  it("autocomplétion : réponses Google douteuses -> jamais d'erreur serveur, jamais plus de 5 résultats, identifiants piégés écartés", async () => {
    const c = await mkClient("c");
    const bodies: Array<[string, () => Response]> = [
      ["10 suggestions", () => AUTO(10)],
      ["placeId piégé", () => AUTO(1, { placeId: "../../v1/places/x?key=1" })],
      ["textes non texte", () => new Response(JSON.stringify({ suggestions: [{ placePrediction: { placeId: "ChIJabcdefghij1", text: { text: 42 }, structuredFormat: { mainText: { text: { x: 1 } }, secondaryText: [] } } }] }), { status: 200 })],
      ["suggestions pas un tableau", () => new Response(JSON.stringify({ suggestions: "x" }), { status: 200 })],
      ["éléments nuls", () => new Response(JSON.stringify({ suggestions: [null, 1, "a", {}, { placePrediction: null }] }), { status: 200 })],
      ["corps vide", () => new Response("", { status: 200 })],
      ["JSON invalide", () => new Response("<html>", { status: 200 })],
      ["null", () => new Response("null", { status: 200 })],
    ];
    for (const [name, make] of bodies) {
      await resetRates();
      handler = make;
      const r = await ac(c, { input: "12 rue", sessionToken: "session-abcdef12" });
      expect(r.status, name).toBe(200);
      const j = await r.json();
      expect(j.suggestions.length, name).toBeLessThanOrEqual(5);
      for (const s of j.suggestions) {
        expect(s.placeId, name).toMatch(/^[A-Za-z0-9_-]{10,300}$/);
        expect(typeof s.primaryText).toBe("string");
      }
    }
  });
  it("Google en échec (429, 500, 403 avec la clé dans le message, réseau coupé) : 502 maps_failed, la clé n'apparaît jamais", async () => {
    const c = await mkClient("c");
    for (const status of [400, 403, 429, 500, 503]) {
      await resetRates();
      handler = () => new Response(JSON.stringify({ error: { message: `API key cle-maps-factice invalid (${status})` } }), { status });
      const r = await ac(c, { input: "12 rue", sessionToken: "session-abcdef12" });
      expect(r.status, String(status)).toBe(502);
      const text = await r.text();
      expect(text).not.toContain("cle-");
      expect(JSON.parse(text).code).toBe("maps_failed");
    }
    google.restore();
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: any, init?: any) => {
      const u = typeof input === "string" ? input : input.url ?? input.href;
      if (String(u).includes("googleapis.com")) throw new TypeError("fetch failed cle-maps-factice");
      return real(input, init);
    }) as typeof fetch;
    await resetRates();
    const r = await ac(c, { input: "12 rue", sessionToken: "session-abcdef12" });
    globalThis.fetch = real;
    expect(r.status).toBe(502);
    expect(await r.text()).not.toContain("cle-");
  });
  it("détails : identifiants et jetons piégés -> 400 ; la requête Google est exactement celle attendue (aucun paramètre ajouté, clé en en-tête)", async () => {
    const c = await mkClient("c");
    const ok = { placeId: "ChIJabcdefghij1", sessionToken: "session-abcdef12" };
    for (const body of [
      { ...ok, placeId: "ChIJ?key=evil" }, { ...ok, placeId: "a/../b" }, { ...ok, placeId: "%2e%2e%2fx" }, { ...ok, placeId: "short" }, { ...ok, placeId: "x".repeat(301) }, { ...ok, placeId: "é".repeat(12) }, { ...ok, placeId: ["ChIJabcdefghij1"] }, { ...ok, placeId: 1234567890 },
      { ...ok, sessionToken: "abc&key=evil1" }, { ...ok, sessionToken: "abcdefgh#frag" }, { ...ok, sessionToken: "" },
    ]) {
      await resetRates();
      expect((await det(c, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(google.calls).toHaveLength(0);
    handler = () => new Response(JSON.stringify({ id: "ChIJabcdefghij1", displayName: { text: "X" }, formattedAddress: "1 Rue A, 75001 Paris, France", location: { latitude: 48.86, longitude: 2.34 } }), { status: 200 });
    expect((await det(c, ok)).status).toBe(200);
    const g = google.calls[0];
    expect(g.url).toBe("https://places.googleapis.com/v1/places/ChIJabcdefghij1?languageCode=fr&regionCode=FR&sessionToken=session-abcdef12");
    expect(g.url).not.toContain("key");
    expect((g.init.headers as any)["x-goog-api-key"]).toBe("cle-maps-factice");
  });
  it("détails : Google sans position, position invalide, texte absent -> 404 ; échec non mis en cache ; succès mis en cache pour tous les comptes", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const body = { placeId: "ChIJabcdefghij1", sessionToken: "session-abcdef12" };
    for (const bad of [{}, { id: "x", formattedAddress: "1 Rue A", location: { latitude: 999, longitude: 2 } }, { formattedAddress: "", location: { latitude: 48, longitude: 2 } }, { formattedAddress: "x", location: { latitude: "48", longitude: 2 } }]) {
      await resetRates();
      handler = () => new Response(JSON.stringify(bad), { status: 200 });
      expect((await det(a, body)).status, JSON.stringify(bad)).toBe(404);
    }
    handler = () => new Response("{}", { status: 500 });
    expect((await det(a, body)).status).toBe(502);
    const before = google.calls.length;
    handler = () => new Response(JSON.stringify({ displayName: { text: "X" }, formattedAddress: "1 Rue A, 75001 Paris, France", location: { latitude: 48.86, longitude: 2.34 } }), { status: 200 });
    expect((await det(a, body)).status).toBe(200);
    expect(google.calls.length).toBe(before + 1);
    const hit = await det(b, body);
    expect(hit.status).toBe(200);
    expect(google.calls.length).toBe(before + 1);
    expect(JSON.stringify(await hit.json())).not.toContain(a.uid);
  });
  it("lieu hors zone : les détails répondent, mais le devis refuse (Lyon, Marseille)", async () => {
    handler = () => new Response(JSON.stringify({ displayName: { text: "Place Bellecour" }, formattedAddress: "Place Bellecour, 69002 Lyon, France", location: { latitude: 45.757, longitude: 4.832 } }), { status: 200 });
    const c = await mkClient("c");
    const place = (await (await det(c, { placeId: "ChIJlyonlyonly1", sessionToken: "session-abcdef12" })).json()).place;
    expect(place.address).toBe("Place Bellecour, 69002 Lyon");
    const r = await call(quoteRoute, c, { depart: { placeId: place.placeId }, arrivee: PLACES.rivoli, when: { mode: "later", at: day } });
    expect(r.status).toBe(400);
    expect(["distance_invalid", "address_mismatch"]).toContain((await r.json()).code);
  });
  it("aucune clé : 503 maps_unavailable (autocomplétion, détails non en cache, géocodage inverse en zone) ; réponse en cache servie ; hors zone -> 404 avant la clé", async () => {
    const c = await mkClient("c");
    handler = () => new Response(JSON.stringify({ displayName: { text: "X" }, formattedAddress: "1 Rue A, 75001 Paris, France", location: { latitude: 48.86, longitude: 2.34 } }), { status: 200 });
    expect((await det(c, { placeId: "ChIJabcdefghij1", sessionToken: "session-abcdef12" })).status).toBe(200);
    delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
    delete process.env.GOOGLE_ROUTES_API_KEY;
    const n = google.calls.length;
    expect((await ac(c, { input: "12 rue", sessionToken: "session-abcdef12" })).status).toBe(503);
    expect((await det(c, { placeId: "ChIJabcdefghij1", sessionToken: "session-abcdef12" })).status).toBe(200);
    expect((await det(c, { placeId: "ChIJabcdefghij2", sessionToken: "session-abcdef12" })).status).toBe(503);
    const rev = (qs: string) => reverseRoute(jsonRequest(`/api/client/places/reverse${qs}`, { token: c.token, method: "GET" }));
    expect((await rev("?lat=48.85&lng=2.35")).status).toBe(503);
    expect((await rev("?lat=45.75&lng=4.83")).status).toBe(404);
    expect(google.calls.length).toBe(n);
  });
});

describe("géocodage inverse : zone, paramètres, cache", () => {
  const geo = (over: object = {}) =>
    new Response(JSON.stringify({ status: "OK", results: [{ address_components: [
      { long_name: "10", types: ["street_number"] }, { long_name: "Rue de Rivoli", types: ["route"] },
      { long_name: "Paris", types: ["locality"] }, { long_name: "75001", types: ["postal_code"] }],
      geometry: { location: { lat: 48.8556, lng: 2.3606 } }, ...over }] }), { status: 200 });
  const rev = (c: TestClient, qs: string) => reverseRoute(jsonRequest(`/api/client/places/reverse${qs}`, { token: c.token, method: "GET" }));
  const geoCalls = () => google.calls.filter((x) => String(x.url).includes("geocode")).length;

  it("paramètres invalides -> 400 sans appel Google", async () => {
    handler = () => geo();
    const c = await mkClient("c");
    for (const qs of ["", "?lat=48.85", "?lng=2.35", "?lat=&lng=", "?lat=abc&lng=2", "?lat=NaN&lng=2", "?lat=Infinity&lng=2", "?lat=-Infinity&lng=2", "?lat=48.85&lng=1e999", "?lat=91&lng=2", "?lat=48&lng=181", "?lat=48.85abc&lng=2", "?lat=48,85&lng=2"]) {
      await resetRates();
      expect((await rev(c, qs)).status, qs).toBe(400);
    }
    expect(geoCalls()).toBe(0);
  });
  it("hors Île-de-France : 404 out_of_area sans appel Google ; frontière des 120 km autour de Paris", async () => {
    handler = () => geo();
    const c = await mkClient("c");
    for (const qs of ["?lat=45.75&lng=4.83", "?lat=90&lng=180", "?lat=-90&lng=-180", "?lat=0&lng=0", "?lat=51.5&lng=-0.12"]) {
      await resetRates();
      const r = await rev(c, qs);
      expect(r.status, qs).toBe(404);
      expect((await r.json()).code).toBe("out_of_area");
    }
    expect(geoCalls()).toBe(0);
    const north = (km: number) => 48.8566 + km / 111.195;
    expect((await rev(c, `?lat=${north(119)}&lng=2.3522`)).status).toBe(200);
    expect(geoCalls()).toBe(1);
    await resetRates();
    expect((await json(await rev(c, `?lat=${north(121)}&lng=2.3522`))).code).toBe("out_of_area");
    expect(geoCalls()).toBe(1);
  });
  it("réponses Google douteuses : statuts d'erreur -> 502 non mis en cache ; aucun résultat utilisable -> 404 non mis en cache ; succès ensuite mis en cache", async () => {
    const c = await mkClient("c");
    const qs = "?lat=48.8556&lng=2.3606";
    const attempts: Array<[string, () => Response, number]> = [
      ["OVER_QUERY_LIMIT", () => new Response(JSON.stringify({ status: "OVER_QUERY_LIMIT", results: [] }), { status: 200 }), 502],
      ["REQUEST_DENIED", () => new Response(JSON.stringify({ status: "REQUEST_DENIED", error_message: "key cle-maps-factice", results: [] }), { status: 200 }), 502],
      ["HTTP 500", () => new Response("", { status: 500 }), 502],
      ["JSON invalide", () => new Response("<html>", { status: 200 }), 404],
      ["ZERO_RESULTS", () => new Response(JSON.stringify({ status: "ZERO_RESULTS", results: [] }), { status: 200 }), 404],
      ["sans rue", () => geo({ address_components: [{ long_name: "Paris", types: ["locality"] }, { long_name: "75001", types: ["postal_code"] }] }), 404],
      ["code postal hors zone", () => geo({ address_components: [{ long_name: "1", types: ["street_number"] }, { long_name: "Rue X", types: ["route"] }, { long_name: "Lyon", types: ["locality"] }, { long_name: "69002", types: ["postal_code"] }] }), 404],
      ["code postal à 4 chiffres", () => geo({ address_components: [{ long_name: "1", types: ["street_number"] }, { long_name: "Rue X", types: ["route"] }, { long_name: "Paris", types: ["locality"] }, { long_name: "7501", types: ["postal_code"] }] }), 404],
      ["coordonnées sans rapport avec la zone", () => geo({ geometry: { location: { lat: 45.7, lng: 4.8 } } }), 404],
    ];
    for (const [name, make, status] of attempts) {
      await resetRates();
      handler = make;
      const before = geoCalls();
      const r = await rev(c, qs);
      expect(r.status, name).toBe(status);
      expect(await r.text(), name).not.toContain("cle-");
      expect(geoCalls(), name).toBe(before + 1);
    }
    const nb = geoCalls();
    handler = () => geo();
    expect((await rev(c, qs)).status).toBe(200);
    expect((await rev(c, qs)).status).toBe(200);
    expect(geoCalls()).toBe(nb + 1);
  });
  it("cache : 25 m partagés, 60 m non ; le résultat en cache ne contient aucune donnée du premier demandeur", async () => {
    handler = () => geo();
    const a = await mkClient("a");
    const b = await mkClient("b");
    expect((await rev(a, "?lat=48.85555&lng=2.36058")).status).toBe(200);
    expect((await rev(b, "?lat=48.85562&lng=2.36062")).status).toBe(200);
    expect(geoCalls()).toBe(1);
    expect((await rev(b, "?lat=48.85615&lng=2.36058")).status).toBe(200);
    expect(geoCalls()).toBe(2);
    const text = JSON.stringify(await json(await rev(b, "?lat=48.85555&lng=2.36058")));
    expect(text).not.toContain(a.uid);
  });
  it("cache TTL : valide jusqu'à la dernière milliseconde, expiré ensuite ; plafond de taille respecté ; clear", () => {
    const cache = new TtlCache<number>(1000, 3);
    cache.set("a", 1, 0);
    expect(cache.get("a", 999)).toBe(1);
    expect(cache.get("a", 1000)).toBeUndefined();
    cache.set("a", 1, 0);
    cache.set("b", 2, 0);
    cache.set("c", 3, 0);
    cache.set("d", 4, 10);
    expect(cache.get("a", 10)).toBeUndefined();
    expect([cache.get("b", 10), cache.get("c", 10), cache.get("d", 10)]).toEqual([2, 3, 4]);
    cache.set("e", 5, 2000);
    expect(cache.get("b", 2000)).toBeUndefined();
    expect(cache.get("e", 2000)).toBe(5);
    cache.clear();
    expect(cache.get("e", 2000)).toBeUndefined();
  });
});

// ============================================================================ DEVIS : CORPS HOSTILES

describe("devis : corps et adresses hostiles", () => {
  const q = (c: TestClient, body: unknown) => call(quoteRoute, c, body);
  const ok = () => ({ depart: PLACES.rivoli, arrivee: PLACES.orly, when: { mode: "later", at: day } });
  it("structures invalides -> 400 propre, aucun devis enregistré, aucun appel Google", async () => {
    const c = await mkClient("c");
    const bad: unknown[] = [
      {}, { ...ok(), depart: null }, { ...ok(), depart: "Paris" }, { ...ok(), depart: [] }, { ...ok(), arrivee: undefined },
      // Adresse et coordonnées libres (sans référence serveur), références mal formées : refusées.
      { ...ok(), depart: { address: PLACES.rivoli.address, lat: PLACES.rivoli.lat, lng: PLACES.rivoli.lng } }, { ...ok(), depart: { placeId: "" } }, { ...ok(), depart: { placeId: "court" } },
      { ...ok(), depart: { placeId: 12 } }, { ...ok(), depart: { placeId: "../../etc/passwd" } }, { ...ok(), depart: { placeId: "a".repeat(301) } }, { ...ok(), depart: { reverseId: "abc" } },
      { ...ok(), depart: { reverseId: 5 } }, { ...ok(), depart: { shortcutId: "inconnu" } }, { ...ok(), depart: { shortcutId: ["cdg"] } }, { ...ok(), depart: { lat: 48.85, lng: 2.35 } },
      { ...ok(), when: undefined }, { ...ok(), when: "now" }, { ...ok(), when: { mode: "NOW" } }, { ...ok(), when: { mode: "later" } }, { ...ok(), when: { mode: "later", at: 12 } }, { ...ok(), when: { mode: "yesterday" } }, { ...ok(), when: [] },
      { ...ok(), service: "vip" }, { ...ok(), service: 1 }, { ...ok(), service: null },
    ];
    for (const body of bad) {
      await resetRates();
      const r = await q(c, body);
      expect(r.status, JSON.stringify(body)?.slice(0, 90)).toBe(400);
    }
    expect((await db().collection("clientQuotes").get()).size).toBe(0);
    expect(google.calls).toHaveLength(0);
  });
  it("adresses ambiguës ou piégées : deux codes postaux, aucun, mot-clé d'aéroport sans le bon code postal -> pas de forfait aéroport", async () => {
    const c = await mkClient("c");
    const dep = (key: string, address: string, p: any = PLACES.rivoli) => registerPlace(key, { ...p, address });
    const two = await q(c, { ...ok(), depart: dep("deux", "10 Rue X, 75001 Paris 75002") });
    expect((await two.json()).code).toBe("address_incomplete");
    const none = await q(c, { ...ok(), depart: dep("aucun", "10 Rue de Rivoli, Paris") });
    expect((await none.json()).code).toBe("address_incomplete");
    // « Charles de Gaulle » dans une adresse parisienne : zone Paris, donc coordonnées de CDG refusées.
    const fakeParis = await q(c, { ...ok(), arrivee: registerPlace("etoile", { address: "Place Charles de Gaulle, 75008 Paris", lat: PLACES.cdg.lat, lng: PLACES.cdg.lng }) });
    expect(fakeParis.status).toBe(400);
    expect((await fakeParis.json()).code).toBe("address_mismatch");
    // Mot-clé Orly avec un code postal de Paris : zone Paris, coordonnées d'Orly refusées.
    const fakeOrly = await q(c, { ...ok(), arrivee: registerPlace("rueorly", { address: "Rue d'Orly, 75014 Paris", lat: PLACES.orly.lat, lng: PLACES.orly.lng }) });
    expect((await fakeOrly.json()).code).toBe("address_mismatch");
    // Code postal de Roissy avec les coordonnées de Paris : refusé (le forfait CDG n'est pas obtenu avec une fausse position).
    const fakeCdg = await q(c, { ...ok(), arrivee: registerPlace("cdgfaux", { address: PLACES.cdg.address, lat: PLACES.rivoli.lat + 0.01, lng: PLACES.rivoli.lng }) });
    expect((await fakeCdg.json()).code).toBe("address_mismatch");
  });
  it("même point, départ et arrivée à moins de 100 m sous deux écritures -> same_address ; mise à disposition toujours en devis, adresses validées", async () => {
    const c = await mkClient("c");
    const r = await q(c, { ...ok(), arrivee: registerPlace("meme", { address: "12 Rue de Rivoli, 75001 Paris", lat: PLACES.rivoli.lat + 0.0003, lng: PLACES.rivoli.lng }) });
    expect((await r.json()).code).toBe("same_address");
    const md = await q(c, { ...ok(), service: "mise_a_disposition" });
    expect(await md.json()).toMatchObject({ requiresDevis: true, reason: "mise_a_disposition", quoteId: null, price: null });
    expect((await q(c, { ...ok(), service: "mise_a_disposition", depart: { address: "", lat: 1, lng: 1 } })).status).toBe(400);
    expect((await db().collection("clientQuotes").get()).size).toBe(0);
  });
  it("un devis enregistré ne contient que des données du serveur et le compte du jeton ; expiration à 10 minutes", async () => {
    const c = await mkClient("c");
    const j = await (await q(c, { ...ok(), quoteId: "forgé", uid: "autre", order: { intentId: "pi_x" }, totalCents: 1, expiresAt: "2099-01-01" })).json();
    expect(j.quoteId).not.toBe("forgé");
    const s = (await db().collection("clientQuotes").doc(j.quoteId).get()).data()!;
    expect(s.uid).toBe(c.uid);
    expect(s.order).toBeNull();
    expect(s.totalCents).toBe(7600);
    expect((s.expiresAt as Timestamp).toMillis() - (s.createdAt as Timestamp).toMillis()).toBe(600_000);
    expect(Object.keys(s).sort()).toEqual(["arrivee", "createdAt", "depart", "departureAt", "distanceKm", "distanceMeters", "durationSeconds", "expiresAt", "horsForfait", "laterAt", "mode", "order", "totalCents", "uid"]);
  });
});

void POLY;
void finalizeRoute;
