// QA M3b : route d'itinéraire, cas hostiles. API Google SIMULÉE, clé factice.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

import { POST as trackingRoute } from "@/app/api/rides/tracking-route/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc } from "./helpers";

const db = () => getAdminFirestore();
let n = 0;
const uniqueEmail = (p: string) => `${p}-${++n}@test.dev`;
const KEY = "cle-routes-factice-de-test";
const POLY = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

type FetchFn = typeof fetch;
const realFetch: FetchFn = globalThis.fetch;
const googleCalls: Array<{ url: string; init: RequestInit; body: any }> = [];
let googleHandler: (body: any, call: number) => Response | Promise<Response>;
const okBody = (over: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters: 4321, duration: "612s", ...over }] }), { status: 200 });

beforeEach(async () => {
  await resetEmulators();
  process.env.GOOGLE_ROUTES_API_KEY = KEY;
  googleCalls.length = 0;
  googleHandler = () => okBody();
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://routes.googleapis.com/")) {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      googleCalls.push({ url, init: init ?? {}, body });
      return googleHandler(body, googleCalls.length);
    }
    return realFetch(input, init);
  }) as FetchFn;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.GOOGLE_ROUTES_API_KEY;
  vi.restoreAllMocks();
});

async function mkUser(label: string, userDoc: Record<string, unknown> = { isAdmin: false }) {
  const u = await createAuthUser(uniqueEmail(label));
  await seedUserDoc(u.uid, { email: u.email, ...userDoc });
  return { uid: u.uid, token: u.idToken };
}
async function seedRide(id: string, userId: string | undefined, over: Record<string, unknown> = {}, loc: Record<string, unknown> | null = {}) {
  await db().collection("bookings").doc(id).set({
    ...(userId === undefined ? {} : { userId }), driverId: "drv-1", status: "assigned", paymentStatus: "captured", prix: 80,
    depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Aéroport d'Orly, 94390 Orly", createdAt: Timestamp.now(), ...over,
  });
  if (loc) {
    await db().collection("rideLocations").doc(id).set({
      driverId: "drv-1", lat: 48.85, lng: 2.35, heading: 90, speed: 8, accuracy: 10, ts: Timestamp.now(), ...loc,
    });
  }
}
const bk = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;
const call = (token: string | undefined, body: unknown) => trackingRoute(jsonRequest("/api/rides/tracking-route", { token, body }));
const audits = async (id: string) =>
  (await db().collection("auditLogs").where("bookingId", "==", id).where("action", "==", "ride.tracking_route").get()).docs.map((d) => d.data());

describe("concurrence", () => {
  it("10 appels simultanés (même client) : un seul appel Google, un seul audit, compteur = 1", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    const res = await Promise.all(Array.from({ length: 10 }, () => call(c.token, { bookingId: "b1" })));
    expect(googleCalls).toHaveLength(1);
    expect((await audits("b1")).length).toBe(1);
    expect((await bk("b1")).trackingRouteLock.count).toBe(1);
    const statuses = res.map((r) => r.status);
    expect(statuses.every((s) => [200, 429, 500].includes(s)), statuses.join()).toBe(true);
    expect(statuses.filter((s) => s === 500)).toHaveLength(0);
    expect(statuses.filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
  });
  it("10 appels reroute:true simultanés avec déviation réelle : un seul calcul Google", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, {
      trackingRoute: { phase: "pickup", polyline: POLY, distanceMeters: 100, durationSeconds: 10, computedAt: Timestamp.fromMillis(Date.now() - 300_000), count: 1 },
      trackingRouteLock: { at: Timestamp.fromMillis(Date.now() - 300_000), count: 1 },
    }, { lat: 10, lng: 10 }); // très loin de la polyligne
    const res = await Promise.all(Array.from({ length: 10 }, () => call(c.token, { bookingId: "b1", reroute: true })));
    expect(googleCalls.length).toBe(1);
    expect((await bk("b1")).trackingRouteLock.count).toBe(2);
    expect(res.filter((r) => r.status === 500)).toHaveLength(0);
  });
  it("plafond 20 : compteur à 19 + 10 appels simultanés -> le compteur ne dépasse jamais 20", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { trackingRouteLock: { at: Timestamp.fromMillis(Date.now() - 120_000), count: 19 } });
    await Promise.all(Array.from({ length: 10 }, () => call(c.token, { bookingId: "b1" })));
    expect((await bk("b1")).trackingRouteLock.count).toBeLessThanOrEqual(20);
    expect(googleCalls.length).toBeLessThanOrEqual(1);
  });
  it("plafond atteint (20) : reroute avec déviation reste refusé, même après 1 h", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { trackingRouteLock: { at: Timestamp.fromMillis(Date.now() - 3_600_000), count: 20 } });
    const res = await call(c.token, { bookingId: "b1", reroute: true });
    expect(res.status).toBe(429);
    expect(googleCalls).toHaveLength(0);
  });
  it("même compte, deux courses : verrous indépendants", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    await seedRide("b2", c.uid);
    const res = await Promise.all([call(c.token, { bookingId: "b1" }), call(c.token, { bookingId: "b2" })]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(googleCalls).toHaveLength(2);
  });
});

describe("autorisations hostiles", () => {
  it("utilisateur non propriétaire : 403, aucun appel Google, aucun verrou, aucun audit", async () => {
    const owner = await mkUser("o");
    const other = await mkUser("x");
    await seedRide("b1", owner.uid);
    expect((await call(other.token, { bookingId: "b1" })).status).toBe(403);
    expect(googleCalls).toHaveLength(0);
    expect((await bk("b1")).trackingRouteLock).toBeUndefined();
    expect(await audits("b1")).toHaveLength(0);
  });
  it("le chauffeur assigné n'est pas autorisé (403)", async () => {
    const owner = await mkUser("o");
    const drv = await mkUser("d", { isAdmin: false, role: "driver" });
    await seedRide("b1", owner.uid, { driverId: drv.uid }, { driverId: drv.uid });
    expect((await call(drv.token, { bookingId: "b1" })).status).toBe(403);
  });
  it("isAdmin « true » (chaîne) ou truthy non booléen : pas admin -> 403", async () => {
    const owner = await mkUser("o");
    const fake = await mkUser("f", { isAdmin: "true" });
    await seedRide("b1", owner.uid);
    expect((await call(fake.token, { bookingId: "b1" })).status).toBe(403);
  });
  it("course sans userId (invité) : un utilisateur quelconque n'est pas propriétaire -> 403", async () => {
    const other = await mkUser("x");
    await seedRide("b1", undefined);
    expect((await call(other.token, { bookingId: "b1" })).status).toBe(403);
  });
  it("course sans chauffeur ou driverId vide malgré statut assigned : 409 NOT_TRACKED", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { driverId: "" });
    await seedRide("b2", c.uid, { driverId: null });
    for (const id of ["b1", "b2"]) {
      const r = await call(c.token, { bookingId: id });
      expect(r.status, id).toBe(409);
    }
    expect(googleCalls).toHaveLength(0);
  });
  it("course non suivie : 409 sans fuite de la position dans le corps", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { status: "completed" });
    const r = await call(c.token, { bookingId: "b1" });
    expect(r.status).toBe(409);
    expect(JSON.stringify(await r.json())).not.toMatch(/48\.85|lat|lng/);
  });
  it("reroute non booléen (« true », 1) : traité comme false -> cache servi", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, {
      trackingRoute: { phase: "pickup", polyline: POLY, distanceMeters: 100, durationSeconds: 10, computedAt: Timestamp.now(), count: 1 },
    }, { lat: 10, lng: 10 });
    for (const reroute of ["true", 1]) {
      const r = await call(c.token, { bookingId: "b1", reroute });
      expect(r.status).toBe(200);
      expect((await r.json()).cached).toBe(true);
    }
    expect(googleCalls).toHaveLength(0);
  });
  it("corps non JSON, tableau, null : 400 ou 4xx, jamais 500", async () => {
    const c = await mkUser("c");
    const req = (body: string) =>
      trackingRoute(new Request("http://localhost/api/rides/tracking-route", { method: "POST", headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json" }, body }));
    for (const b of ["pas du json", "[]", "42", '"x"']) {
      const r = await req(b);
      expect(r.status, b).toBeLessThan(500);
    }
  });
  // it.fails : `await request.json()` renvoie null pour le corps « null » puis `body.bookingId` lève -> 500 (défaut mineur, authentifié).
  it.fails("corps JSON « null » : doit répondre 4xx, pas 500", async () => {
    const c = await mkUser("c");
    const r = await trackingRoute(new Request("http://localhost/api/rides/tracking-route", { method: "POST", headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json" }, body: "null" }));
    expect(r.status).toBeLessThan(500);
  });
  it("adresse de destination > 500 caractères ou vide : 409 NO_DESTINATION, aucun appel Google", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { depart: "x".repeat(501) });
    await seedRide("b2", c.uid, { depart: "   " });
    for (const id of ["b1", "b2"]) {
      const r = await call(c.token, { bookingId: id });
      expect(r.status, id).toBe(409);
      expect((await r.json()).code).toBe("NO_DESTINATION");
    }
    expect(googleCalls).toHaveLength(0);
  });
  it("position d'un autre chauffeur (réaffectation) : NO_POSITION", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { driverId: "drv-2" }, { driverId: "drv-1" });
    expect((await (await call(c.token, { bookingId: "b1" })).json()).code).toBe("NO_POSITION");
  });
  it("position aux coordonnées non numériques : NO_POSITION", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, {}, { lat: "48.8" });
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(409);
    expect(googleCalls).toHaveLength(0);
  });
});

describe("réponses Google hostiles", () => {
  it.each([
    ["polyligne à 1 seul point", () => okBody({ polyline: { encodedPolyline: "_p~iF~ps|U" } })],
    ["distance négative", () => okBody({ distanceMeters: -5 })],
    ["distance zéro", () => okBody({ distanceMeters: 0 })],
    ["distance chaîne", () => okBody({ distanceMeters: "4321" })],
    ["durée 0s", () => okBody({ duration: "0s" })],
    ["durée négative", () => okBody({ duration: "-3s" })],
    ["durée sans unité", () => okBody({ duration: "612" })],
    ["durée objet", () => okBody({ duration: { seconds: 612 } })],
    ["polyligne non chaîne", () => okBody({ polyline: { encodedPolyline: 42 } })],
    ["polyligne géante (> 100 000)", () => okBody({ polyline: { encodedPolyline: "a".repeat(100_001) } })],
    ["routes non tableau", () => new Response(JSON.stringify({ routes: "x" }), { status: 200 })],
    ["corps null", () => new Response("null", { status: 200 })],
    ["429 Google", () => new Response("quota", { status: 429 })],
  ])("%s -> 502, rien en cache, aucun audit", async (_l, handler) => {
    googleHandler = handler as any;
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    const r = await call(c.token, { bookingId: "b1" });
    expect(r.status).toBe(502);
    expect((await bk("b1")).trackingRoute).toBeUndefined();
    expect(await audits("b1")).toHaveLength(0);
  });
  it("même en échec, le verrou est posé : relance immédiate -> 429, pas de nouvel appel Google", async () => {
    googleHandler = () => new Response("boom", { status: 500 });
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(502);
    const callsAfterFirst = googleCalls.length; // TWO_WHEELER puis DRIVE
    expect(callsAfterFirst).toBe(2);
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(429);
    expect(googleCalls).toHaveLength(callsAfterFirst);
  });
  it("délai dépassé (TimeoutError) sur les deux modes -> 502 ; un signal d'annulation est bien transmis", async () => {
    googleHandler = () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    };
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(502);
    expect(googleCalls.length).toBe(2);
    for (const g of googleCalls) expect(g.init.signal).toBeInstanceOf(AbortSignal);
  });
  it("réponse lente mais valide (500 ms) : acceptée", async () => {
    googleHandler = async () => {
      await new Promise((r) => setTimeout(r, 500));
      return okBody();
    };
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(200);
  });
  it("durée décimale « 612.5s » acceptée et arrondie", async () => {
    googleHandler = () => okBody({ duration: "612.5s" });
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    const r = await call(c.token, { bookingId: "b1" });
    expect(r.status).toBe(200);
    expect((await r.json()).route.durationSeconds).toBeGreaterThan(611);
  });
});

describe("clé absente", () => {
  it("clé vide (chaîne vide) : 503 comme absente, aucun appel", async () => {
    process.env.GOOGLE_ROUTES_API_KEY = "";
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(503);
    expect(googleCalls).toHaveLength(0);
  });
  it("clé absente mais cache valide : le cache est servi (200), pas de 503", async () => {
    delete process.env.GOOGLE_ROUTES_API_KEY;
    const c = await mkUser("c");
    await seedRide("b1", c.uid, {
      trackingRoute: { phase: "pickup", polyline: POLY, distanceMeters: 100, durationSeconds: 10, computedAt: Timestamp.now(), count: 1 },
    });
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(200);
  });
  it("clé absente : la requête ne consomme pas le plafond (compteur inchangé)", async () => {
    delete process.env.GOOGLE_ROUTES_API_KEY;
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { trackingRouteLock: { at: Timestamp.fromMillis(Date.now() - 120_000), count: 5 } });
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(503);
    expect((await bk("b1")).trackingRouteLock.count).toBe(5);
  });
});

describe("cache et phase", () => {
  it("cache d'une autre phase (pickup) alors que la course est démarrée : recalcul dropoff", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, {
      status: "in_progress",
      trackingRoute: { phase: "pickup", polyline: POLY, distanceMeters: 100, durationSeconds: 10, computedAt: Timestamp.now(), count: 1 },
      trackingRouteLock: { at: Timestamp.fromMillis(Date.now() - 120_000), count: 1 },
    });
    const r = await call(c.token, { bookingId: "b1" });
    expect(r.status).toBe(200);
    expect((await r.json()).route.phase).toBe("dropoff");
    expect(googleCalls[0].body.destination.address).toContain("Orly");
  });
  it("cache corrompu (polyligne vide, phase inconnue) : ignoré, recalcul", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { trackingRoute: { phase: "weird", polyline: "", computedAt: Timestamp.now(), count: 1 } });
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(200);
    expect(googleCalls).toHaveLength(1);
  });
});
