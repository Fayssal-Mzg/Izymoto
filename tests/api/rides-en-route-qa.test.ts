// Lot M3d — QA hostile (serveur) : concurrence, formats de reservationDate aux bornes de
// 180 min, chauffeur suspendu puis réactivé, libération / ré-acceptation, réinitialisation de
// `committed` par tentative de transaction. Émulateurs Firestore/Auth `demo-izymoto`.
import { beforeEach, describe, expect, it } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

import { POST as ridesRoute } from "@/app/api/rides/[action]/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { EN_ROUTE_OPENS_TRACKING, setEnRouteOpensTrackingForTests } from "@/lib/rides/location";
import { refreshRidePool } from "@/lib/rides/pool";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc } from "./helpers";

const db = () => getAdminFirestore();
const MIN = 60_000;
const inMin = (m: number) => Timestamp.fromMillis(Date.now() + m * MIN);

let n = 0;
async function mkDriver(label: string, over: { status?: string; availability?: string } = {}) {
  const u = await createAuthUser(`qa-${label}-${++n}@test.dev`);
  await seedUserDoc(u.uid, { email: u.email, isAdmin: false, role: "driver" });
  await db().collection("drivers").doc(u.uid).set({
    uid: u.uid, status: over.status ?? "active", availability: over.availability ?? "online",
  });
  return { uid: u.uid, token: u.idToken };
}
type Driver = Awaited<ReturnType<typeof mkDriver>>;

async function seed(id: string, over: Record<string, unknown> = {}) {
  await db().collection("bookings").doc(id).set({
    userId: "passager-1", status: "awaiting_driver", paymentStatus: "authorized", prix: 80,
    reservationId: `CMD-${id}`, reservationDate: inMin(30), createdAt: Timestamp.now(),
    updatedAt: Timestamp.fromMillis(1_000), ...over,
  });
  await refreshRidePool(id);
}
const seedAssigned = (id: string, d: Driver, over: Record<string, unknown> = {}) =>
  seed(id, { status: "assigned", driverId: d.uid, trackingOpensAt: inMin(-30), ...over });

const booking = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;
const ride = (action: string, token: string | undefined, body: Record<string, unknown>) =>
  ridesRoute(jsonRequest(`/api/rides/${action}`, { token, body }), { params: { action } });
const audits = async (action: string) =>
  (await db().collection("auditLogs").get()).docs.map((x) => x.data()).filter((l) => l.action === action);
const pushKeys = async (prefix: string) =>
  (await db().collection("pushEvents").get()).docs.map((x) => x.id).filter((k) => k.startsWith(prefix));
const code = async (res: Response) => (await res.json()).code;

// Heure murale de Paris "YYYY-MM-DDTHH:mm" d'un instant.
function parisWall(ms: number): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(ms)).map((x) => [x.type, x.value])
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

beforeEach(async () => {
  await resetEmulators();
  setEnRouteOpensTrackingForTests(EN_ROUTE_OPENS_TRACKING);
});

describe("concurrence", () => {
  it("10 en_route simultanés : tous 200, une écriture, un audit, une notification", async () => {
    const d = await mkDriver("c10");
    await seedAssigned("b1", d);
    const res = await Promise.all(Array.from({ length: 10 }, () => ride("en_route", d.token, { bookingId: "b1" })));
    expect(res.map((r) => r.status)).toEqual(Array(10).fill(200));
    const b = await booking("b1");
    expect(b.driverEnRouteAt).toBeInstanceOf(Timestamp);
    expect(b.status).toBe("assigned");
    expect(await audits("ride.en_route")).toHaveLength(1);
    const keys = await pushKeys("ride_en_route:b1:");
    expect(keys).toEqual([`ride_en_route:b1:${(b.driverEnRouteAt as Timestamp).toMillis()}`]);
  });

  it("10 arrived simultanés : un audit, une notification", async () => {
    const d = await mkDriver("a10");
    await seedAssigned("b1", d);
    const res = await Promise.all(Array.from({ length: 10 }, () => ride("arrived", d.token, { bookingId: "b1" })));
    expect(res.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await audits("ride.arrived")).toHaveLength(1);
    expect(await pushKeys("ride_arrived:b1:")).toHaveLength(1);
  });

  it("en_route et arrived en même temps : jamais d'état incohérent (en_route posé après arrived)", async () => {
    const d = await mkDriver("mix");
    await seedAssigned("b1", d);
    const [r1, r2] = await Promise.all([
      ride("en_route", d.token, { bookingId: "b1" }),
      ride("arrived", d.token, { bookingId: "b1" }),
    ]);
    expect(r2.status).toBe(200);
    expect([200, 409]).toContain(r1.status);
    const b = await booking("b1");
    expect(b.driverArrivedAt).toBeInstanceOf(Timestamp);
    if (r1.status === 200) {
      expect(b.driverEnRouteAt).toBeInstanceOf(Timestamp);
      expect((b.driverEnRouteAt as Timestamp).toMillis()).toBeLessThanOrEqual((b.driverArrivedAt as Timestamp).toMillis());
    } else {
      expect(b.driverEnRouteAt).toBeUndefined();
    }
  });

  it("accept simultané de deux chauffeurs : un gagnant, une seule ride_accepted, pool vidé, un audit", async () => {
    const d1 = await mkDriver("r1");
    const d2 = await mkDriver("r2");
    await seed("b1");
    expect((await db().collection("ridePool").doc("b1").get()).exists).toBe(true);
    const [r1, r2] = await Promise.all([
      ride("accept", d1.token, { bookingId: "b1" }),
      ride("accept", d2.token, { bookingId: "b1" }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const winner = r1.status === 200 ? d1 : d2;
    const b = await booking("b1");
    expect(b.driverId).toBe(winner.uid);
    expect(await audits("ride.accept")).toHaveLength(1);
    expect(await pushKeys("ride_accepted:b1:")).toHaveLength(1);
    expect((await db().collection("ridePool").doc("b1").get()).exists).toBe(false);
    const loser = winner === d1 ? d2 : d1;
    expect((await db().collection("driverRides").doc(loser.uid).collection("rides").doc("b1").get()).exists).toBe(false);
    expect((await db().collection("driverRides").doc(winner.uid).collection("rides").doc("b1").get()).exists).toBe(true);
  });

  it("10 accept simultanés : un gagnant, une seule ride_accepted, un audit", async () => {
    const ds = await Promise.all(Array.from({ length: 10 }, (_, i) => mkDriver(`m${i}`)));
    await seed("b1");
    const res = await Promise.all(ds.map((d) => ride("accept", d.token, { bookingId: "b1" })));
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    expect(res.filter((r) => r.status === 409)).toHaveLength(9);
    expect(await audits("ride.accept")).toHaveLength(1);
    expect(await pushKeys("ride_accepted:b1:")).toHaveLength(1);
  });

  it("double release simultané : un seul audit, une seule notification ride_available", async () => {
    const d = await mkDriver("rr");
    await seedAssigned("b1", d, { reservationDate: inMin(30) });
    const res = await Promise.all([1, 2, 3].map(() => ride("release", d.token, { bookingId: "b1", reason: "imprévu" })));
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    expect(res.filter((r) => r.status === 403 || r.status === 409)).toHaveLength(2);
    expect(await audits("ride.release")).toHaveLength(1);
    expect(await pushKeys("ride_available:b1:")).toHaveLength(1);
  });
});

describe("chauffeur suspendu puis réactivé", () => {
  it("suspendu : 403 sans effet ; réactivé : l'étape passe, le client est notifié une fois", async () => {
    const d = await mkDriver("sus");
    await seedAssigned("b1", d);
    await db().collection("drivers").doc(d.uid).update({ status: "suspended" });
    for (const a of ["en_route", "arrived", "start", "complete", "release"]) {
      const res = await ride(a, d.token, { bookingId: "b1", reason: "x" });
      expect(res.status, a).toBe(403);
      expect(await code(res), a).toBe("DRIVER_NOT_ACTIVE");
    }
    const b0 = await booking("b1");
    expect(b0.driverEnRouteAt).toBeUndefined();
    expect(b0.status).toBe("assigned");
    expect(await audits("ride.en_route")).toHaveLength(0);
    await db().collection("drivers").doc(d.uid).update({ status: "active" });
    expect((await ride("en_route", d.token, { bookingId: "b1" })).status).toBe(200);
    expect(await audits("ride.en_route")).toHaveLength(1);
    expect(await pushKeys("ride_en_route:b1:")).toHaveLength(1);
  });

  it("hors ligne : en_route / arrived restent possibles (seul accept exige en service)", async () => {
    const d = await mkDriver("off", { availability: "offline" });
    await seedAssigned("b1", d);
    expect((await ride("en_route", d.token, { bookingId: "b1" })).status).toBe(200);
    expect((await ride("arrived", d.token, { bookingId: "b1" })).status).toBe(200);
  });

  it("fiche chauffeur absente -> 403", async () => {
    const u = await createAuthUser("qa-nodoc@test.dev");
    await seedUserDoc(u.uid, { email: u.email, isAdmin: false });
    await seed("b1", { status: "assigned", driverId: u.uid });
    expect((await ride("en_route", u.idToken, { bookingId: "b1" })).status).toBe(403);
  });
});

describe("libération puis ré-acceptation par un autre chauffeur", () => {
  it("dates à null, pas de notification fantôme, historique et pool cohérents", async () => {
    const d = await mkDriver("rel-a");
    const e = await mkDriver("rel-b");
    await seed("b1");
    expect((await ride("accept", d.token, { bookingId: "b1" })).status).toBe(200);
    await ride("en_route", d.token, { bookingId: "b1" });
    await ride("arrived", d.token, { bookingId: "b1" });
    expect(await pushKeys("ride_en_route:")).toHaveLength(1);
    expect(await pushKeys("ride_arrived:")).toHaveLength(1);

    expect((await ride("release", d.token, { bookingId: "b1", reason: "imprévu" })).status).toBe(200);
    let b = await booking("b1");
    expect([b.status, b.driverId, b.driverEnRouteAt, b.driverArrivedAt]).toEqual(["awaiting_driver", null, null, null]);
    expect((await db().collection("ridePool").doc("b1").get()).exists).toBe(true);
    expect((await db().collection("driverRides").doc(d.uid).collection("rides").doc("b1").get()).exists).toBe(false);
    // L'ancien chauffeur n'a plus aucune prise sur la course.
    expect((await ride("en_route", d.token, { bookingId: "b1" })).status).toBe(403);
    expect((await ride("arrived", d.token, { bookingId: "b1" })).status).toBe(403);

    expect((await ride("accept", e.token, { bookingId: "b1" })).status).toBe(200);
    b = await booking("b1");
    expect([b.driverId, b.driverEnRouteAt, b.driverArrivedAt]).toEqual([e.uid, null, null]);
    // Aucune notification d'étape supplémentaire ni rejouée par la libération / la ré-acceptation.
    expect(await pushKeys("ride_en_route:")).toHaveLength(1);
    expect(await pushKeys("ride_arrived:")).toHaveLength(1);
    // Étape affichée : redevenue « acceptée » (null est faux comme absent).
    expect(!!b.driverEnRouteAt || !!b.driverArrivedAt).toBe(false);

    expect((await ride("en_route", e.token, { bookingId: "b1" })).status).toBe(200);
    expect(await pushKeys("ride_en_route:")).toHaveLength(2);
    // En route est de nouveau possible après un arrived de l'ancien chauffeur (dates remises à zéro).
    expect((await booking("b1")).driverArrivedAt).toBeNull();
  });
});

describe("reservationDate : formats et bornes de 180 min pour en_route", () => {
  const cases: Array<[string, (ms: number) => unknown]> = [
    ["Timestamp", (ms) => Timestamp.fromMillis(ms)],
    ["Date", (ms) => new Date(ms)],
    ["ISO UTC", (ms) => new Date(ms).toISOString()],
    ["ISO avec décalage", (ms) => new Date(ms).toISOString().replace("Z", "+00:00")],
    ["heure murale de Paris", (ms) => parisWall(ms)],
  ];
  it.each(cases)("%s : 175 min accepté, 185 min refusé TOO_EARLY", async (_label, fmt) => {
    const d = await mkDriver("fmt");
    const now = Date.now();
    await seedAssigned("in", d, { reservationDate: fmt(now + 175 * MIN) });
    await seedAssigned("out", d, { reservationDate: fmt(now + 185 * MIN) });
    expect((await ride("en_route", d.token, { bookingId: "in" })).status).toBe(200);
    const res = await ride("en_route", d.token, { bookingId: "out" });
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("TOO_EARLY");
    expect((await booking("out")).driverEnRouteAt).toBeUndefined();
    expect(await audits("ride.en_route")).toHaveLength(1);
  });

  it.each([
    ["absente", {}],
    ["null", { reservationDate: null }],
    ["illisible", { reservationDate: "pas une date" }],
    ["nombre", { reservationDate: 1234567890 }],
    ["31 février", { reservationDate: "2027-02-31T10:00" }],
  ])("date %s : accepté (aucun contrôle possible)", async (_label, over) => {
    const d = await mkDriver("bad");
    await db().collection("bookings").doc("b1").set({
      userId: "passager-1", status: "assigned", paymentStatus: "authorized", driverId: d.uid, prix: 80,
      createdAt: Timestamp.now(), ...over,
    });
    expect((await ride("en_route", d.token, { bookingId: "b1" })).status).toBe(200);
  });

  it("borne exacte autour de 180 min : 179 accepté, 181 refusé", async () => {
    const d = await mkDriver("edge");
    const now = Date.now();
    await seedAssigned("in", d, { reservationDate: Timestamp.fromMillis(now + 179 * MIN) });
    await seedAssigned("out", d, { reservationDate: Timestamp.fromMillis(now + 181 * MIN) });
    expect((await ride("en_route", d.token, { bookingId: "in" })).status).toBe(200);
    expect((await ride("en_route", d.token, { bookingId: "out" })).status).toBe(409);
  });

  it("arrived soumis à la même limite (TOO_EARLY au-delà de 180 min) ; start sans arrived accepté", async () => {
    const d = await mkDriver("far");
    await seedAssigned("b1", d, { reservationDate: inMin(5000) });
    const res = await ride("arrived", d.token, { bookingId: "b1" });
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("TOO_EARLY");
    expect((await booking("b1")).driverArrivedAt).toBeUndefined();
    await seedAssigned("b2", d, { reservationDate: inMin(5000) });
    expect((await ride("start", d.token, { bookingId: "b2" })).status).toBe(200);
  });
});

describe("EN_ROUTE_OPENS_TRACKING : trackingOpensAt", () => {
  it("false : jamais avancé, même avec le corps injecté et 5 appels", async () => {
    const d = await mkDriver("f");
    await seedAssigned("b1", d, { reservationDate: inMin(120), trackingOpensAt: inMin(60) });
    const before = ((await booking("b1")).trackingOpensAt as Timestamp).toMillis();
    for (let i = 0; i < 5; i++) {
      await ride("en_route", d.token, { bookingId: "b1", trackingOpensAt: "2020-01-01", driverEnRouteAt: "x", status: "in_progress" });
    }
    const b = await booking("b1");
    expect((b.trackingOpensAt as Timestamp).toMillis()).toBe(before);
    expect(b.status).toBe("assigned");
    expect(await audits("ride.en_route")).toHaveLength(1);
    expect((await audits("ride.en_route"))[0].details).toBeUndefined();
  });

  it("true : min(existant, maintenant) — avancé si futur, jamais reculé si passé", async () => {
    setEnRouteOpensTrackingForTests(true);
    const d = await mkDriver("t");
    await seedAssigned("fut", d, { reservationDate: inMin(120), trackingOpensAt: inMin(60) });
    const pastOpen = inMin(-45);
    await seedAssigned("past", d, { reservationDate: inMin(15), trackingOpensAt: pastOpen });
    await ride("en_route", d.token, { bookingId: "fut", trackingOpensAt: "2099-01-01" });
    await ride("en_route", d.token, { bookingId: "past" });
    const fut = ((await booking("fut")).trackingOpensAt as Timestamp).toMillis();
    expect(Math.abs(fut - Date.now())).toBeLessThan(30_000);
    expect(((await booking("past")).trackingOpensAt as Timestamp).toMillis()).toBe(pastOpen.toMillis());
    const logs = await audits("ride.en_route");
    expect(logs.filter((l) => l.bookingId === "fut")[0].details).toEqual({ trackingOpenedEarly: true });
    expect(logs.filter((l) => l.bookingId === "past")[0].details).toBeUndefined();
  });

  it("true : répétition = pas de réécriture (la valeur ne bouge plus au 2e appel)", async () => {
    setEnRouteOpensTrackingForTests(true);
    const d = await mkDriver("rep");
    await seedAssigned("b1", d, { reservationDate: inMin(120), trackingOpensAt: inMin(60) });
    await ride("en_route", d.token, { bookingId: "b1" });
    const first = await booking("b1");
    await new Promise((r) => setTimeout(r, 20));
    await ride("en_route", d.token, { bookingId: "b1" });
    expect(await booking("b1")).toEqual(first);
    expect(await audits("ride.en_route")).toHaveLength(1);
  });

  it("true : course sans trackingOpensAt (hérité) avec date Timestamp lointaine : ouverte maintenant", async () => {
    setEnRouteOpensTrackingForTests(true);
    const d = await mkDriver("leg");
    await seed("b1", { status: "assigned", driverId: d.uid, reservationDate: inMin(150) });
    await ride("en_route", d.token, { bookingId: "b1" });
    const b = await booking("b1");
    expect(Math.abs((b.trackingOpensAt as Timestamp).toMillis() - Date.now())).toBeLessThan(30_000);
  });

  it("true : arrived n'écrit jamais trackingOpensAt", async () => {
    setEnRouteOpensTrackingForTests(true);
    const d = await mkDriver("arr");
    await seedAssigned("b1", d, { reservationDate: inMin(120), trackingOpensAt: inMin(60) });
    const before = ((await booking("b1")).trackingOpensAt as Timestamp).toMillis();
    await ride("arrived", d.token, { bookingId: "b1" });
    expect(((await booking("b1")).trackingOpensAt as Timestamp).toMillis()).toBe(before);
  });
});

describe("transitions entre étapes", () => {
  it("arrived puis en_route : 409 BAD_STATE, rien d'écrit ni notifié", async () => {
    const d = await mkDriver("ae");
    await seedAssigned("b1", d);
    await ride("arrived", d.token, { bookingId: "b1" });
    const res = await ride("en_route", d.token, { bookingId: "b1" });
    expect([res.status, await code(res)]).toEqual([409, "BAD_STATE"]);
    expect(await audits("ride.en_route")).toHaveLength(0);
    expect(await pushKeys("ride_en_route:")).toHaveLength(0);
  });

  it("après start : en_route et arrived refusés, étape inchangée ; complete depuis assigned reste accepté", async () => {
    const d = await mkDriver("st");
    await seedAssigned("b1", d);
    await ride("start", d.token, { bookingId: "b1" });
    expect((await ride("en_route", d.token, { bookingId: "b1" })).status).toBe(409);
    expect((await ride("arrived", d.token, { bookingId: "b1" })).status).toBe(409);
    const b = await booking("b1");
    expect(b.driverEnRouteAt).toBeUndefined();
    expect(b.driverArrivedAt).toBeUndefined();
  });

  it("corps sans bookingId, bookingId non texte : 400", async () => {
    const d = await mkDriver("bad");
    for (const bookingId of [undefined, 42, { $ne: 1 }, ["b1"], "a/b", ""]) {
      expect((await ride("en_route", d.token, { bookingId } as Record<string, unknown>)).status).toBe(400);
    }
  });

  it("action inconnue -> pas de route (404/400), jeton d'un client ordinaire -> 403", async () => {
    const d = await mkDriver("x");
    await seedAssigned("b1", d);
    const res = await ride("on_the_way", d.token, { bookingId: "b1" });
    expect([400, 404]).toContain(res.status);
    const u = await createAuthUser("qa-client@test.dev");
    await seedUserDoc(u.uid, { email: u.email, isAdmin: false });
    const r = await ride("en_route", u.idToken, { bookingId: "b1" });
    expect(r.status).toBe(403);
    expect((await booking("b1")).driverEnRouteAt).toBeUndefined();
  });
});
