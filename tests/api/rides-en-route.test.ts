// Lot M3d-1 (SENSIBLE) : étapes « en route » / « arrivé » du chauffeur, par dates serveur
// (`driverEnRouteAt`, `driverArrivedAt`), sans nouveau statut. POST /api/rides/{en_route|arrived}.
// Admin SDK + émulateurs Firestore/Auth `demo-izymoto`.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

import { POST as ridesRoute } from "@/app/api/rides/[action]/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { clientMessage } from "@/lib/push/events";
import { EN_ROUTE_MAX_LEAD_MINUTES, EN_ROUTE_OPENS_TRACKING, isEnRouteOpeningTracking, setEnRouteOpensTrackingForTests } from "@/lib/rides/location";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc } from "./helpers";

const db = () => getAdminFirestore();
const MIN = 60_000;
const inMin = (m: number) => Timestamp.fromMillis(Date.now() + m * MIN);

let n = 0;
async function mkDriver(label: string, over: { status?: string } = {}) {
  const u = await createAuthUser(`${label}-${++n}@test.dev`);
  await seedUserDoc(u.uid, { email: u.email, isAdmin: false, role: "driver" });
  await db().collection("drivers").doc(u.uid).set({ uid: u.uid, status: over.status ?? "active", availability: "online" });
  return { uid: u.uid, token: u.idToken };
}

type Driver = Awaited<ReturnType<typeof mkDriver>>;

// Course assignée à `d`, partant dans `departInMin` minutes.
async function seedAssigned(id: string, d: Driver, departInMin: number, over: Record<string, unknown> = {}) {
  await db().collection("bookings").doc(id).set({
    userId: "passager-1",
    status: "assigned",
    paymentStatus: "authorized",
    driverId: d.uid,
    prix: 80,
    reservationDate: inMin(departInMin),
    trackingOpensAt: inMin(departInMin - 60),
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.fromMillis(1_000),
    ...over,
  });
}

const booking = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;
const ride = (action: string, token: string | undefined, body: Record<string, unknown>) =>
  ridesRoute(jsonRequest(`/api/rides/${action}`, { token, body }), { params: { action } });
const audits = async (action?: string) =>
  (await db().collection("auditLogs").get()).docs.map((x) => x.data()).filter((l) => !action || l.action === action);
const pushKeys = async (prefix: string) =>
  (await db().collection("pushEvents").get()).docs.map((x) => x.id).filter((k) => k.startsWith(prefix));
const code = async (res: Response) => (await res.json()).code;

beforeEach(async () => {
  await resetEmulators();
  setEnRouteOpensTrackingForTests(EN_ROUTE_OPENS_TRACKING);
});

describe("valeurs par défaut", () => {
  it("EN_ROUTE_OPENS_TRACKING = false, fenêtre de 180 min", () => {
    expect(EN_ROUTE_OPENS_TRACKING).toBe(false);
    expect(EN_ROUTE_MAX_LEAD_MINUTES).toBe(180);
  });
});

describe("injection d'EN_ROUTE_OPENS_TRACKING", () => {
  it("l'injecteur refuse de s'exécuter hors des tests (production)", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(() => setEnRouteOpensTrackingForTests(true)).toThrow();
      expect(isEnRouteOpeningTracking()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("en_route / arrived : cas nominaux", () => {
  it("en_route : date posée, statut inchangé, un audit, une notification client", async () => {
    const d = await mkDriver("a");
    await seedAssigned("b1", d, 90);
    const res = await ride("en_route", d.token, { bookingId: "b1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "assigned" });
    const b = await booking("b1");
    expect(b.status).toBe("assigned");
    expect(b.driverEnRouteAt).toBeInstanceOf(Timestamp);
    expect(b.driverArrivedAt).toBeUndefined();
    const logs = await audits("ride.en_route");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actorUid: d.uid, actorRole: "driver", bookingId: "b1" });
    expect(logs[0].details).toBeUndefined();
    expect(await pushKeys("ride_en_route:b1:")).toHaveLength(1);
  });

  it("arrived sans en_route préalable : accepté", async () => {
    const d = await mkDriver("b");
    await seedAssigned("b1", d, 10);
    expect((await ride("arrived", d.token, { bookingId: "b1" })).status).toBe(200);
    const b = await booking("b1");
    expect(b.driverArrivedAt).toBeInstanceOf(Timestamp);
    expect(b.driverEnRouteAt).toBeUndefined();
    expect(await audits("ride.arrived")).toHaveLength(1);
    expect(await pushKeys("ride_arrived:b1:")).toHaveLength(1);
  });

  it("parcours complet en_route -> arrived -> start -> complete", async () => {
    const d = await mkDriver("c");
    await seedAssigned("b1", d, 30);
    for (const a of ["en_route", "arrived", "start", "complete"]) {
      expect((await ride(a, d.token, { bookingId: "b1" })).status, a).toBe(200);
    }
    const b = await booking("b1");
    expect(b.status).toBe("completed_by_driver");
    expect(b.driverEnRouteAt).toBeInstanceOf(Timestamp);
    expect(b.driverArrivedAt).toBeInstanceOf(Timestamp);
  });

  it("start reste possible sans « arrivé » ni « en route »", async () => {
    const d = await mkDriver("d");
    await seedAssigned("b1", d, 30);
    expect((await ride("start", d.token, { bookingId: "b1" })).status).toBe(200);
    expect((await booking("b1")).status).toBe("in_progress");
  });

  it("invité : étape enregistrée, aucune notification", async () => {
    const d = await mkDriver("e");
    await seedAssigned("b1", d, 30, { userId: "guest_abc" });
    expect((await ride("en_route", d.token, { bookingId: "b1" })).status).toBe(200);
    expect(await pushKeys("ride_en_route:")).toHaveLength(0);
  });
});

describe("idempotence", () => {
  it.each(["en_route", "arrived"])("%s répété : 200, aucune écriture, un seul audit, une seule notification", async (action) => {
    const d = await mkDriver("i");
    await seedAssigned("b1", d, 30);
    expect((await ride(action, d.token, { bookingId: "b1" })).status).toBe(200);
    const first = await booking("b1");
    for (let i = 0; i < 2; i++) {
      const again = await ride(action, d.token, { bookingId: "b1" });
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ status: "assigned" });
    }
    expect(await booking("b1")).toEqual(first);
    expect(await audits(`ride.${action}`)).toHaveLength(1);
    expect(await pushKeys(`ride_${action}:`)).toHaveLength(1);
  });

  it("appels simultanés : une seule écriture, un seul audit", async () => {
    const d = await mkDriver("j");
    await seedAssigned("b1", d, 30);
    const res = await Promise.all([1, 2, 3].map(() => ride("en_route", d.token, { bookingId: "b1" })));
    expect(res.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await audits("ride.en_route")).toHaveLength(1);
    expect(await pushKeys("ride_en_route:")).toHaveLength(1);
  });
});

describe("refus", () => {
  it.each(["en_route", "arrived"])("%s sans jeton -> 401, course intacte", async (action) => {
    const d = await mkDriver("k");
    await seedAssigned("b1", d, 30);
    expect((await ride(action, undefined, { bookingId: "b1" })).status).toBe(401);
    const b = await booking("b1");
    expect(b.driverEnRouteAt).toBeUndefined();
    expect(b.driverArrivedAt).toBeUndefined();
  });

  it.each(["en_route", "arrived"])("%s : course d'un autre chauffeur -> 403 NOT_YOUR_RIDE", async (action) => {
    const d = await mkDriver("l");
    const other = await mkDriver("m");
    await seedAssigned("b1", d, 30);
    const res = await ride(action, other.token, { bookingId: "b1" });
    expect(res.status).toBe(403);
    expect(await code(res)).toBe("NOT_YOUR_RIDE");
    expect((await booking("b1")).driverEnRouteAt).toBeUndefined();
    expect(await audits()).toHaveLength(0);
  });

  it("corps injecté (driverId, uid, dates, statut) ignoré : l'appelant est celui du jeton", async () => {
    const d = await mkDriver("n");
    const other = await mkDriver("o");
    await seedAssigned("b1", d, 30);
    const res = await ride("en_route", other.token, {
      bookingId: "b1", driverId: d.uid, uid: d.uid, userId: d.uid, driverEnRouteAt: "2020-01-01", status: "in_progress",
    });
    expect(res.status).toBe(403);
    const b = await booking("b1");
    expect(b.driverEnRouteAt).toBeUndefined();
    expect(b.status).toBe("assigned");
    // Le bon chauffeur ne peut pas imposer la date ni le statut non plus.
    expect((await ride("en_route", d.token, { bookingId: "b1", driverEnRouteAt: "2020-01-01", status: "in_progress" })).status).toBe(200);
    const after = await booking("b1");
    expect(after.status).toBe("assigned");
    expect(Math.abs((after.driverEnRouteAt as Timestamp).toMillis() - Date.now())).toBeLessThan(30_000);
  });

  it.each(["en_route", "arrived"])("%s : chauffeur suspendu -> 403 DRIVER_NOT_ACTIVE", async (action) => {
    const d = await mkDriver("p", { status: "suspended" });
    await seedAssigned("b1", d, 30);
    const res = await ride(action, d.token, { bookingId: "b1" });
    expect(res.status).toBe(403);
    expect(await code(res)).toBe("DRIVER_NOT_ACTIVE");
  });

  it.each([
    ["en_route", "in_progress"], ["arrived", "in_progress"],
    ["en_route", "awaiting_driver"], ["arrived", "awaiting_driver"],
    ["en_route", "cancelled"], ["arrived", "cancelled"],
    ["en_route", "completed_by_driver"], ["arrived", "completed_by_driver"],
  ])("%s depuis %s -> 409 BAD_STATE, rien écrit", async (action, status) => {
    const d = await mkDriver("q");
    await seedAssigned("b1", d, 30, { status });
    const res = await ride(action, d.token, { bookingId: "b1" });
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("BAD_STATE");
    expect((await booking("b1")).driverEnRouteAt).toBeUndefined();
    expect(await audits()).toHaveLength(0);
  });

  it("en_route après arrived -> 409 BAD_STATE", async () => {
    const d = await mkDriver("r");
    await seedAssigned("b1", d, 30);
    await ride("arrived", d.token, { bookingId: "b1" });
    const res = await ride("en_route", d.token, { bookingId: "b1" });
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("BAD_STATE");
    expect((await booking("b1")).driverEnRouteAt).toBeUndefined();
  });

  it("identifiant de course invalide ou inconnu -> 400 / 404", async () => {
    const d = await mkDriver("s");
    expect((await ride("en_route", d.token, { bookingId: "../x" })).status).toBe(400);
    expect((await ride("arrived", d.token, {})).status).toBe(400);
    expect((await ride("en_route", d.token, { bookingId: "nope" })).status).toBe(404);
  });
});

describe("TOO_EARLY : départ à plus de 180 min", () => {
  it("course dans 10 jours -> 409 TOO_EARLY, rien écrit", async () => {
    const d = await mkDriver("t");
    await seedAssigned("b1", d, 10 * 24 * 60);
    const res = await ride("en_route", d.token, { bookingId: "b1" });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("TOO_EARLY");
    expect(body.error).toContain("3 h");
    expect((await booking("b1")).driverEnRouteAt).toBeUndefined();
    expect(await audits()).toHaveLength(0);
  });

  it("limite : 175 min accepté, 185 min refusé, départ passé accepté", async () => {
    const d = await mkDriver("u");
    await seedAssigned("in", d, 175);
    await seedAssigned("out", d, 185);
    await seedAssigned("late", d, -20);
    expect((await ride("en_route", d.token, { bookingId: "in" })).status).toBe(200);
    expect((await ride("en_route", d.token, { bookingId: "out" })).status).toBe(409);
    expect((await ride("en_route", d.token, { bookingId: "late" })).status).toBe(200);
  });

  it("date de départ illisible : acceptée (aucun contrôle possible)", async () => {
    const d = await mkDriver("v");
    await seedAssigned("b1", d, 30, { reservationDate: "n'importe quoi" });
    expect((await ride("en_route", d.token, { bookingId: "b1" })).status).toBe(200);
  });

  it("arrived soumis à la même limite : 10 jours -> 409 TOO_EARLY, 175 min accepté, date illisible acceptée", async () => {
    const d = await mkDriver("w");
    await seedAssigned("b1", d, 10 * 24 * 60);
    await seedAssigned("b2", d, 175);
    await seedAssigned("b3", d, 30, { reservationDate: "n'importe quoi" });
    const res = await ride("arrived", d.token, { bookingId: "b1" });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe("TOO_EARLY");
    expect(body.error).toContain("3 h");
    expect((await booking("b1")).driverArrivedAt).toBeUndefined();
    expect(await audits()).toHaveLength(0);
    expect((await ride("arrived", d.token, { bookingId: "b2" })).status).toBe(200);
    expect((await ride("arrived", d.token, { bookingId: "b3" })).status).toBe(200);
  });
});

describe("EN_ROUTE_OPENS_TRACKING", () => {
  it("false (défaut) : en_route n'avance pas trackingOpensAt", async () => {
    const d = await mkDriver("x");
    await seedAssigned("b1", d, 120);
    const before = (await booking("b1")).trackingOpensAt as Timestamp;
    expect((await ride("en_route", d.token, { bookingId: "b1" })).status).toBe(200);
    expect(((await booking("b1")).trackingOpensAt as Timestamp).toMillis()).toBe(before.toMillis());
    expect((await audits("ride.en_route"))[0].details).toBeUndefined();
  });

  it("true : en_route ouvre le partage maintenant, journalisé", async () => {
    setEnRouteOpensTrackingForTests(true);
    const d = await mkDriver("y");
    await seedAssigned("b1", d, 120);
    expect((await ride("en_route", d.token, { bookingId: "b1" })).status).toBe(200);
    const b = await booking("b1");
    expect(Math.abs((b.trackingOpensAt as Timestamp).toMillis() - Date.now())).toBeLessThan(30_000);
    expect((await audits("ride.en_route"))[0].details).toEqual({ trackingOpenedEarly: true });
  });

  it("true : fenêtre déjà ouverte -> inchangée, pas de marqueur ; arrived n'y touche jamais", async () => {
    setEnRouteOpensTrackingForTests(true);
    const d = await mkDriver("z");
    await seedAssigned("b1", d, 30);
    await seedAssigned("b2", d, 120);
    const open = ((await booking("b1")).trackingOpensAt as Timestamp).toMillis();
    await ride("en_route", d.token, { bookingId: "b1" });
    expect(((await booking("b1")).trackingOpensAt as Timestamp).toMillis()).toBe(open);
    expect((await audits("ride.en_route"))[0].details).toBeUndefined();
    const b2 = ((await booking("b2")).trackingOpensAt as Timestamp).toMillis();
    await ride("arrived", d.token, { bookingId: "b2" });
    expect(((await booking("b2")).trackingOpensAt as Timestamp).toMillis()).toBe(b2);
  });
});

describe("release après en_route / arrived", () => {
  it("remet les dates à null, la course au pool, efface la position et la fenêtre", async () => {
    const d = await mkDriver("rel");
    await seedAssigned("b1", d, 30);
    await db().collection("rideLocations").doc("b1").set({ driverId: d.uid, ts: Timestamp.now(), lat: 48.85, lng: 2.35 });
    await ride("en_route", d.token, { bookingId: "b1" });
    await ride("arrived", d.token, { bookingId: "b1" });
    const res = await ride("release", d.token, { bookingId: "b1", reason: "imprévu" });
    expect(res.status).toBe(200);
    const b = await booking("b1");
    expect(b.status).toBe("awaiting_driver");
    expect(b.driverId).toBeNull();
    expect(b.driverEnRouteAt).toBeNull();
    expect(b.driverArrivedAt).toBeNull();
    expect(b.trackingOpensAt).toBeUndefined();
    expect((await db().collection("rideLocations").doc("b1").get()).exists).toBe(false);
  });

  it("après libération, un autre chauffeur repart de zéro", async () => {
    const d = await mkDriver("rel2");
    const e = await mkDriver("rel3");
    await seedAssigned("b1", d, 30);
    await ride("arrived", d.token, { bookingId: "b1" });
    await ride("release", d.token, { bookingId: "b1", reason: "imprévu" });
    expect((await ride("accept", e.token, { bookingId: "b1" })).status).toBe(200);
    expect((await ride("en_route", e.token, { bookingId: "b1" })).status).toBe(200);
    expect((await booking("b1")).driverArrivedAt).toBeNull();
  });
});

describe("textes de notification client", () => {
  it("fixes, sans donnée personnelle", () => {
    const b = { name: "Jean Dupont", phone: "+33612345678", depart: "10 Rue de Rivoli", reservationDate: inMin(60) };
    expect(clientMessage("ride_en_route", "b1", b)).toEqual({
      title: "Chauffeur en route",
      body: "Votre chauffeur est en route vers le point de départ.",
      data: { type: "ride_en_route", bookingId: "b1" },
    });
    expect(clientMessage("ride_arrived", "b1", b)).toEqual({
      title: "Chauffeur arrivé",
      body: "Votre chauffeur vous attend au point de départ.",
      data: { type: "ride_arrived", bookingId: "b1" },
    });
  });
});
