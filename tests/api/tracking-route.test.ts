// Lot M3b-2 (SENSIBLE) : POST /api/rides/tracking-route. L'API Google Routes est SIMULÉE
// (fetch intercepté) : aucun appel réseau réel vers Google, la clé est factice.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

import { POST as trackingRoute } from "@/app/api/rides/tracking-route/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc } from "./helpers";

const db = () => getAdminFirestore();
let n = 0;
const uniqueEmail = (p: string) => `${p}-${++n}@test.dev`;

const KEY = "cle-routes-factice-de-test";
// Polyligne de la documentation Google (3 points).
const POLY = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

type FetchFn = typeof fetch;
const realFetch: FetchFn = globalThis.fetch;
const googleCalls: Array<{ url: string; init: RequestInit; body: any }> = [];
let googleHandler: (body: any, call: number) => Response | Promise<Response>;

const googleOk = (poly = POLY) =>
  new Response(JSON.stringify({ routes: [{ polyline: { encodedPolyline: poly }, distanceMeters: 4321, duration: "612s" }] }), { status: 200 });

beforeEach(async () => {
  await resetEmulators();
  process.env.GOOGLE_ROUTES_API_KEY = KEY;
  googleCalls.length = 0;
  googleHandler = () => googleOk();
  // Seules les requêtes vers Google sont interceptées ; l'émulateur Auth passe par le vrai fetch.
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

async function mkUser(label: string, isAdmin = false) {
  const u = await createAuthUser(uniqueEmail(label));
  await seedUserDoc(u.uid, { email: u.email, isAdmin });
  return { uid: u.uid, token: u.idToken };
}

async function seedRide(id: string, userId: string, over: Record<string, unknown> = {}, loc: Record<string, unknown> | null = {}) {
  await db().collection("bookings").doc(id).set({
    userId, driverId: "drv-1", status: "assigned", paymentStatus: "captured", prix: 80,
    depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Aéroport d'Orly, 94390 Orly",
    createdAt: Timestamp.now(), ...over,
  });
  if (loc) {
    await db().collection("rideLocations").doc(id).set({
      driverId: "drv-1", lat: 48.85, lng: 2.35, heading: 90, speed: 8, accuracy: 10, ts: Timestamp.now(), ...loc,
    });
  }
}
const bk = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;
const call = (token: string | undefined, body: unknown) =>
  trackingRoute(jsonRequest("/api/rides/tracking-route", { token, body }));
const auditOf = async (id: string) =>
  (await db().collection("auditLogs").where("bookingId", "==", id).where("action", "==", "ride.tracking_route").get()).docs.map((d) => d.data());

describe("authentification et propriété", () => {
  it("sans jeton ou jeton invalide -> 401, aucun appel Google", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    expect((await call(undefined, { bookingId: "b1" })).status).toBe(401);
    expect((await call("jeton.invalide", { bookingId: "b1" })).status).toBe(401);
    expect(googleCalls).toHaveLength(0);
  });
  it("l'identité vient du jeton : un uid dans le corps ou l'en-tête est ignoré", async () => {
    const owner = await mkUser("owner");
    const other = await mkUser("other");
    await seedRide("b1", owner.uid);
    const res = await trackingRoute(
      jsonRequest("/api/rides/tracking-route", {
        token: other.token,
        body: { bookingId: "b1", userId: owner.uid, uid: owner.uid },
        headers: { "x-user-id": owner.uid },
      })
    );
    expect(res.status).toBe(403);
    expect(googleCalls).toHaveLength(0);
  });
  it("un autre client, un chauffeur : 403 ; le client de la course : 200", async () => {
    const owner = await mkUser("owner");
    const other = await mkUser("other");
    await seedRide("b1", owner.uid);
    expect((await call(other.token, { bookingId: "b1" })).status).toBe(403);
    expect((await call(owner.token, { bookingId: "b1" })).status).toBe(200);
  });
  it("l'admin peut demander l'itinéraire de n'importe quelle course suivie ; journalisé comme admin", async () => {
    const owner = await mkUser("owner");
    const admin = await mkUser("admin", true);
    await seedRide("b1", owner.uid);
    expect((await call(admin.token, { bookingId: "b1" })).status).toBe(200);
    expect((await auditOf("b1"))[0]).toMatchObject({ actorUid: admin.uid, actorRole: "admin" });
  });
  it("bookingId invalide -> 400 ; course inexistante -> 404", async () => {
    const c = await mkUser("c");
    for (const bookingId of [undefined, 3, "", "a/b", "x".repeat(201)]) {
      expect((await call(c.token, { bookingId })).status, String(bookingId)).toBe(400);
    }
    expect((await call(c.token, { bookingId: "absente" })).status).toBe(404);
  });
});

describe("état de la course", () => {
  it.each(["awaiting_driver", "completed_by_driver", "completed", "cancelled", "pending"])(
    "course %s -> 409 NOT_TRACKED, aucun appel Google",
    async (status) => {
      const c = await mkUser("c");
      await seedRide("b1", c.uid, { status });
      const res = await call(c.token, { bookingId: "b1" });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe("NOT_TRACKED");
      expect(googleCalls).toHaveLength(0);
    }
  );
  it("pas de position -> 409 NO_POSITION ; position d'un autre chauffeur aussi", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, {}, null);
    expect((await (await call(c.token, { bookingId: "b1" })).json()).code).toBe("NO_POSITION");
    await seedRide("b2", c.uid, {}, { driverId: "drv-autre" });
    expect((await (await call(c.token, { bookingId: "b2" })).json()).code).toBe("NO_POSITION");
    expect(googleCalls).toHaveLength(0);
  });
  it("fenêtre de partage fermée (trackingOpensAt dans 2 h) -> 409 TRACKING_NOT_OPEN, aucun appel Google ; ouverte ou in_progress -> 200", async () => {
    const c = await mkUser("c");
    await seedRide("closed", c.uid, { trackingOpensAt: Timestamp.fromMillis(Date.now() + 2 * 3600_000) });
    const res = await call(c.token, { bookingId: "closed" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("TRACKING_NOT_OPEN");
    expect(googleCalls).toHaveLength(0);
    await seedRide("open", c.uid, { trackingOpensAt: Timestamp.fromMillis(Date.now() - 60_000) });
    expect((await call(c.token, { bookingId: "open" })).status).toBe(200);
    await seedRide("rolling", c.uid, { status: "in_progress", trackingOpensAt: Timestamp.fromMillis(Date.now() + 2 * 3600_000) });
    expect((await call(c.token, { bookingId: "rolling" })).status).toBe(200);
  });
  it("position de plus de 2 min -> 409 NO_POSITION, aucun appel Google ; témoin : 1 min -> 200", async () => {
    const c = await mkUser("c");
    await seedRide("old", c.uid, {}, { ts: Timestamp.fromMillis(Date.now() - 121_000) });
    const res = await call(c.token, { bookingId: "old" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("NO_POSITION");
    expect(googleCalls).toHaveLength(0);
    await seedRide("fresh", c.uid, {}, { ts: Timestamp.fromMillis(Date.now() - 60_000) });
    expect((await call(c.token, { bookingId: "fresh" })).status).toBe(200);
  });
});

describe("clé serveur", () => {
  it("clé absente -> 503 ROUTES_NOT_CONFIGURED propre, aucun appel Google, aucun verrou posé", async () => {
    delete process.env.GOOGLE_ROUTES_API_KEY;
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    const res = await call(c.token, { bookingId: "b1" });
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.code).toBe("ROUTES_NOT_CONFIGURED");
    expect(JSON.stringify(json)).not.toMatch(/key|clé|AIza/i);
    expect(googleCalls).toHaveLength(0);
    expect((await bk("b1")).trackingRouteLock).toBeUndefined();
  });
  it("la clé n'est envoyée qu'à Google, en en-tête, et ne figure jamais dans la réponse", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    const res = await call(c.token, { bookingId: "b1" });
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain(KEY);
    expect(googleCalls).toHaveLength(1);
    const headers = googleCalls[0].init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe(KEY);
    expect(googleCalls[0].url).toBe("https://routes.googleapis.com/directions/v2:computeRoutes");
    expect(googleCalls[0].url).not.toContain(KEY);
  });
});

describe("calcul, cache et plafonds", () => {
  it("phase pickup : TWO_WHEELER, destination = adresse de départ ; origine = position du chauffeur ; itinéraire mis en cache", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    const res = await call(c.token, { bookingId: "b1" });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.cached).toBe(false);
    expect(json.route).toMatchObject({ phase: "pickup", polyline: POLY, distanceMeters: 4321, durationSeconds: 612, count: 1 });
    expect(googleCalls[0].body).toMatchObject({
      travelMode: "TWO_WHEELER",
      destination: { address: "10 Rue de Rivoli, 75001 Paris" },
      origin: { location: { latLng: { latitude: 48.85, longitude: 2.35 } } },
    });
    const b = await bk("b1");
    expect(b.trackingRoute).toMatchObject({ phase: "pickup", polyline: POLY, count: 1 });
    expect(b.trackingRoute.computedAt).toBeInstanceOf(Timestamp);
    // Journal d'audit sans coordonnées ni adresse.
    const audit = await auditOf("b1");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUid: c.uid, actorRole: "client", details: { phase: "pickup", count: 1, reroute: false, travelMode: "TWO_WHEELER" } });
    expect(JSON.stringify(audit[0])).not.toMatch(/Rivoli|48\.85/);
  });
  it("phase dropoff (course démarrée) : destination = adresse d'arrivée", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { status: "in_progress" });
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(200);
    expect(googleCalls[0].body.destination).toEqual({ address: "Aéroport d'Orly, 94390 Orly" });
  });
  it("2e demande sans déviation : servie par le cache, UN SEUL appel Google", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    await call(c.token, { bookingId: "b1" });
    const second = await call(c.token, { bookingId: "b1" });
    expect(second.status).toBe(200);
    expect((await second.json()).cached).toBe(true);
    expect(googleCalls).toHaveLength(1);
  });
  it("reroute sans déviation réelle (position sur l'itinéraire) : cache, aucun appel", async () => {
    const c = await mkUser("c");
    // Position exactement sur le premier point de la polyligne (38.5, -120.2).
    await seedRide("b1", c.uid, {}, { lat: 38.5, lng: -120.2 });
    await call(c.token, { bookingId: "b1" });
    const res = await call(c.token, { bookingId: "b1", reroute: true });
    expect(res.status).toBe(200);
    expect((await res.json()).cached).toBe(true);
    expect(googleCalls).toHaveLength(1);
  });
  it("reroute avec déviation réelle : 429 TOO_FREQUENT dans la minute, puis recalcul accepté après", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid); // (48.85, 2.35) est très loin de la polyligne du Nevada
    await call(c.token, { bookingId: "b1" });
    const tooSoon = await call(c.token, { bookingId: "b1", reroute: true });
    expect(tooSoon.status).toBe(429);
    expect((await tooSoon.json()).code).toBe("TOO_FREQUENT");
    expect(googleCalls).toHaveLength(1);
    await db().collection("bookings").doc("b1").update({ "trackingRouteLock.at": Timestamp.fromMillis(Date.now() - 61_000) });
    const later = await call(c.token, { bookingId: "b1", reroute: true });
    expect(later.status).toBe(200);
    expect((await later.json()).route.count).toBe(2);
    expect(googleCalls).toHaveLength(2);
    expect((await auditOf("b1")).map((a) => a.details.reroute).sort()).toEqual([false, true]);
  });
  it("changement de phase (démarrage) : nouveau calcul, soumis à la limite d'une minute", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    await call(c.token, { bookingId: "b1" });
    await db().collection("bookings").doc("b1").update({ status: "in_progress" });
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(429);
    await db().collection("bookings").doc("b1").update({ "trackingRouteLock.at": Timestamp.fromMillis(Date.now() - 61_000) });
    const res = await call(c.token, { bookingId: "b1" });
    expect(res.status).toBe(200);
    expect((await res.json()).route.phase).toBe("dropoff");
  });
  it("plafond de 20 calculs par course -> 429 ROUTE_LIMIT, aucun appel supplémentaire", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid, { trackingRouteLock: { at: Timestamp.fromMillis(Date.now() - 120_000), count: 20 } });
    const res = await call(c.token, { bookingId: "b1" });
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("ROUTE_LIMIT");
    expect(googleCalls).toHaveLength(0);
  });
  it("rafale de demandes simultanées : un seul appel Google", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    const results = await Promise.all(Array.from({ length: 5 }, () => call(c.token, { bookingId: "b1" })));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    expect(googleCalls).toHaveLength(1);
  });
});

describe("pannes de l'API Routes", () => {
  it("TWO_WHEELER refusé -> repli sur DRIVE, journalisé", async () => {
    googleHandler = (body) => (body.travelMode === "TWO_WHEELER" ? new Response("{}", { status: 400 }) : googleOk());
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(200);
    expect(googleCalls.map((g) => g.body.travelMode)).toEqual(["TWO_WHEELER", "DRIVE"]);
    expect((await auditOf("b1"))[0].details.travelMode).toBe("DRIVE");
  });
  it.each([
    ["erreur 500", () => new Response("boom", { status: 500 })],
    ["aucune route", () => new Response(JSON.stringify({ routes: [] }), { status: 200 })],
    ["polyligne invalide", () => googleOk("é€")],
    ["JSON invalide", () => new Response("pas du json", { status: 200 })],
    ["durée invalide", () => new Response(JSON.stringify({ routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters: 10, duration: "bientôt" }] }), { status: 200 })],
  ])("réponse Google inutilisable (%s) -> 502 ROUTES_FAILED, rien n'est mis en cache", async (_l, handler) => {
    googleHandler = handler;
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    const res = await call(c.token, { bookingId: "b1" });
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("ROUTES_FAILED");
    expect((await bk("b1")).trackingRoute).toBeUndefined();
  });
  it("panne réseau -> 502, jamais d'exception non gérée", async () => {
    googleHandler = () => {
      throw new Error("réseau coupé");
    };
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    expect((await call(c.token, { bookingId: "b1" })).status).toBe(502);
  });
  it("course terminée pendant l appel Google : 409, itinéraire jeté, rien écrit", async () => {
    const c = await mkUser("c");
    await seedRide("b1", c.uid);
    googleHandler = async () => {
      // La course se termine pendant que Google répond.
      await db().collection("bookings").doc("b1").update({ status: "completed_by_driver" });
      return googleOk();
    };
    const res = await call(c.token, { bookingId: "b1" });
    expect(res.status).toBe(409);
    expect((await bk("b1")).trackingRoute).toBeUndefined();
    expect(await auditOf("b1")).toHaveLength(0);
  });
});
