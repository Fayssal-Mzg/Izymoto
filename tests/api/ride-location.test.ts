// Lot M3b-1 (SENSIBLE) : effacement serveur de la position du chauffeur (`rideLocations`) et
// de l'itinéraire (`trackingRoute`) — terminer, libérer, statut admin, suppression, resynchro
// (refreshRidePool), purge quotidienne, suppression de compte. Admin SDK + émulateurs.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  customers: { del: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), capture: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("@/lib/emails/reviewRequestEmail", () => ({ sendReviewRequestEmail: vi.fn() }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: vi.fn().mockResolvedValue({ data: { id: "email_test" }, error: null }) };
  },
}));

import { POST as ridesRoute } from "@/app/api/rides/[action]/route";
import { POST as adminBookingRoute } from "@/app/api/admin/booking/route";
import { POST as deleteSelf } from "@/app/api/account/delete/route";
import { GET as cron } from "@/app/api/cron/deferred-holds/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { purgeStaleRideLocations } from "@/lib/rides/location";
import { refreshRidePool } from "@/lib/rides/pool";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc } from "./helpers";

const db = () => getAdminFirestore();
let n = 0;
const uniqueEmail = (p: string) => `${p}-${++n}@test.dev`;

const ROUTE = { phase: "pickup", polyline: "_p~iF~ps|U_ulLnnqC", distanceMeters: 1200, durationSeconds: 300, computedAt: Timestamp.now(), count: 1 };

async function mkDriver(label: string) {
  const u = await createAuthUser(uniqueEmail(label));
  await seedUserDoc(u.uid, { email: u.email, isAdmin: false, role: "driver" });
  await db().collection("drivers").doc(u.uid).set({ uid: u.uid, status: "active", availability: "online" });
  return { uid: u.uid, token: u.idToken };
}
async function mkAdmin() {
  const u = await createAuthUser(uniqueEmail("admin"));
  await seedUserDoc(u.uid, { email: u.email, isAdmin: true });
  return { uid: u.uid, token: u.idToken };
}

// Course attribuée, avec position et itinéraire.
async function seedTracked(id: string, driverId: string, status = "assigned", over: Record<string, unknown> = {}) {
  await db().collection("bookings").doc(id).set({
    userId: "passager-1", status, driverId, paymentStatus: "captured", prix: 80, reservationId: `CMD-${id}`,
    depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Aéroport d'Orly, 94390 Orly",
    reservationDate: Timestamp.fromMillis(Date.now() + 86400000), createdAt: Timestamp.now(),
    trackingRoute: ROUTE, trackingRouteLock: { at: Timestamp.now(), count: 1 },
    ...over,
  });
  await seedLocation(id, driverId);
}
const seedLocation = (id: string, driverId: string, ageMs = 1000) =>
  db().collection("rideLocations").doc(id).set({
    driverId, lat: 48.85, lng: 2.35, heading: 90, speed: 10, accuracy: 8, ts: Timestamp.fromMillis(Date.now() - ageMs),
  });

const hasLoc = async (id: string) => (await db().collection("rideLocations").doc(id).get()).exists;
const bk = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;
const ride = (action: string, token: string, body: Record<string, unknown>) =>
  ridesRoute(jsonRequest(`/api/rides/${action}`, { token, body }), { params: { action } });
const adminBooking = (token: string, body: Record<string, unknown>) =>
  adminBookingRoute(jsonRequest("/api/admin/booking", { token, body }));

beforeEach(async () => {
  await resetEmulators();
  for (const fn of Object.values(stripeMock.paymentIntents)) fn.mockReset();
  stripeMock.paymentIntents.cancel.mockResolvedValue({ id: "pi_x", status: "canceled" });
});

describe("effacement dans la transaction de changement de statut", () => {
  it("démarrer : la position et l'itinéraire sont conservés (course toujours suivie)", async () => {
    const d = await mkDriver("start");
    await seedTracked("b1", d.uid, "assigned");
    const res = await ride("start", d.token, { bookingId: "b1" });
    expect(res.status).toBe(200);
    expect(await hasLoc("b1")).toBe(true);
    expect((await bk("b1")).trackingRoute).toBeTruthy();
  });

  it("terminer : position, itinéraire et verrou effacés ; témoin : le statut a bien changé", async () => {
    const d = await mkDriver("done");
    await seedTracked("b1", d.uid, "in_progress");
    const res = await ride("complete", d.token, { bookingId: "b1" });
    expect(res.status).toBe(200);
    const b = await bk("b1");
    expect(b.status).toBe("completed_by_driver");
    expect(await hasLoc("b1")).toBe(false);
    expect(b.trackingRoute).toBeUndefined();
    expect(b.trackingRouteLock).toBeUndefined();
  });

  it("libérer : position et itinéraire effacés", async () => {
    const d = await mkDriver("rel");
    await seedTracked("b1", d.uid, "assigned");
    const res = await ride("release", d.token, { bookingId: "b1", reason: "Panne" });
    expect(res.status).toBe(200);
    const b = await bk("b1");
    expect(b.status).toBe("awaiting_driver");
    expect(await hasLoc("b1")).toBe(false);
    expect(b.trackingRoute).toBeUndefined();
    // Le plafond de calculs vaut pour toute la course : le compteur survit à la libération.
    expect(b.trackingRouteLock?.count).toBe(1);
  });

  it("changement de chauffeur : itinéraire effacé, compteur conservé ; course annulée ensuite : compteur effacé", async () => {
    const d = await mkDriver("swap");
    const admin = await mkAdmin();
    await seedTracked("b1", d.uid, "assigned", { paymentStatus: "released" });
    expect((await ride("release", d.token, { bookingId: "b1", reason: "Panne" })).status).toBe(200);
    expect((await bk("b1")).trackingRouteLock?.count).toBe(1);
    expect((await adminBooking(admin.token, { bookingId: "b1", status: "cancelled" })).status).toBe(200);
    expect((await bk("b1")).trackingRouteLock).toBeUndefined();
  });

  describe("accepter écrit trackingOpensAt (départ − 60 min), quel que soit le format de la date", () => {
    const seedWaiting = (id: string, reservationDate: unknown) =>
      db().collection("bookings").doc(id).set({
        userId: "passager-1", status: "awaiting_driver", paymentStatus: "authorized", prix: 80, reservationId: `CMD-${id}`,
        depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Orly", createdAt: Timestamp.now(),
        ...(reservationDate === undefined ? {} : { reservationDate }),
      });
    const DEPART = Date.now() + 5 * 3600_000;
    const expectOpens = async (id: string, ms: number) => {
      const t = (await bk(id)).trackingOpensAt as Timestamp;
      expect(t).toBeInstanceOf(Timestamp);
      expect(Math.abs(t.toMillis() - ms)).toBeLessThan(1000);
    };

    it("date Timestamp", async () => {
      const d = await mkDriver("ts");
      await seedWaiting("b1", Timestamp.fromMillis(DEPART));
      expect((await ride("accept", d.token, { bookingId: "b1" })).status).toBe(200);
      await expectOpens("b1", DEPART - 3600_000);
    });
    it("date en texte ISO (courses portefeuille et hybride)", async () => {
      const d = await mkDriver("iso");
      await seedWaiting("b1", new Date(DEPART).toISOString());
      expect((await ride("accept", d.token, { bookingId: "b1" })).status).toBe(200);
      await expectOpens("b1", DEPART - 3600_000);
    });
    it("date absente, illisible ou nulle : ouvert tout de suite, journalisé", async () => {
      for (const [id, value] of [["b1", undefined], ["b2", "bientôt"], ["b3", null]] as const) {
        const d = await mkDriver(`nd-${id}`);
        await seedWaiting(id, value);
        const before = Date.now();
        expect((await ride("accept", d.token, { bookingId: id })).status).toBe(200);
        const t = ((await bk(id)).trackingOpensAt as Timestamp).toMillis();
        expect(t).toBeGreaterThanOrEqual(before - 1000);
        expect(t).toBeLessThanOrEqual(Date.now() + 1000);
        const logs = await db().collection("auditLogs").where("bookingId", "==", id).where("action", "==", "ride.accept").get();
        expect(logs.docs[0].data().details).toEqual({ trackingOpensAtFallback: true });
      }
    });
    it("libérer efface trackingOpensAt (la course repasse en attente de chauffeur) ; la réacceptation le recalcule", async () => {
      const d = await mkDriver("rel");
      const d2 = await mkDriver("rel2");
      await seedWaiting("b1", new Date(DEPART).toISOString());
      await ride("accept", d.token, { bookingId: "b1" });
      expect((await bk("b1")).trackingOpensAt).toBeTruthy();
      expect((await ride("release", d.token, { bookingId: "b1", reason: "Panne" })).status).toBe(200);
      const released = await bk("b1");
      expect(released.status).toBe("awaiting_driver");
      expect(released.driverId).toBeNull();
      expect(released.trackingOpensAt).toBeUndefined();
      expect((await ride("accept", d2.token, { bookingId: "b1" })).status).toBe(200);
      await expectOpens("b1", DEPART - 3600_000);
    });
    it("terminer l'efface ; démarrer le conserve", async () => {
      const d = await mkDriver("fin");
      await seedWaiting("b1", new Date(DEPART).toISOString());
      await ride("accept", d.token, { bookingId: "b1" });
      await ride("start", d.token, { bookingId: "b1" });
      expect((await bk("b1")).trackingOpensAt).toBeTruthy();
      await ride("complete", d.token, { bookingId: "b1" });
      expect((await bk("b1")).trackingOpensAt).toBeUndefined();
    });
    it("trackingOpensAt n'est pas conservé à la pseudonymisation du compte client", async () => {
      const u = await createAuthUser(uniqueEmail("pseudo"));
      await seedUserDoc(u.uid, { email: u.email, isAdmin: false });
      await db().collection("bookings").doc("b1").set({
        userId: u.uid, status: "completed", paymentStatus: "captured", prix: 80, depart: "10 Rue de Rivoli, 75001 Paris",
        arrivee: "Orly, 94390", trackingOpensAt: Timestamp.now(),
      });
      expect((await deleteSelf(jsonRequest("/api/account/delete", { token: u.idToken }))).status).toBe(200);
      expect((await bk("b1")).trackingOpensAt).toBeUndefined();
    });
  });

  it("accepter (nouveau chauffeur) : aucune position héritée", async () => {
    const d = await mkDriver("acc");
    await db().collection("bookings").doc("b1").set({
      userId: "passager-1", status: "awaiting_driver", paymentStatus: "authorized", prix: 80, reservationId: "CMD-b1",
      depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Orly", createdAt: Timestamp.now(),
      reservationDate: Timestamp.fromMillis(Date.now() + 86400000),
    });
    await seedLocation("b1", "ancienChauffeur"); // reliquat
    expect((await ride("accept", d.token, { bookingId: "b1" })).status).toBe(200);
    expect(await hasLoc("b1")).toBe(false);
  });

  it("statut admin (annulation) : effacé ; témoin : course restée à l'état assigned -> position conservée par une autre action", async () => {
    const admin = await mkAdmin();
    const d = await mkDriver("cxl");
    await seedTracked("b1", d.uid, "assigned", { paymentStatus: "released" });
    await seedTracked("b2", d.uid, "assigned", { paymentStatus: "released" });
    expect((await adminBooking(admin.token, { bookingId: "b1", status: "cancelled" })).status).toBe(200);
    const b = await bk("b1");
    expect(b.status).toBe("cancelled");
    expect(await hasLoc("b1")).toBe(false);
    expect(b.trackingRoute).toBeUndefined();
    expect(await hasLoc("b2")).toBe(true); // témoin : l'autre course n'est pas touchée
    expect((await bk("b2")).trackingRoute).toBeTruthy();
  });

  it("suppression admin de la réservation : position effacée", async () => {
    const admin = await mkAdmin();
    const d = await mkDriver("del");
    await seedTracked("b1", d.uid, "assigned", { paymentStatus: "released" });
    const res = await adminBooking(admin.token, { action: "delete", bookingId: "b1" });
    expect(res.status).toBe(200);
    expect((await db().collection("bookings").doc("b1").get()).exists).toBe(false);
    expect(await hasLoc("b1")).toBe(false);
  });
});

describe("refreshRidePool (transitions décidées hors transaction, ex. webhook)", () => {
  it("course passée à completed : position et itinéraire effacés", async () => {
    await seedTracked("b1", "drv-x", "assigned");
    await db().collection("bookings").doc("b1").update({ status: "completed" });
    await refreshRidePool("b1");
    expect(await hasLoc("b1")).toBe(false);
    expect((await bk("b1")).trackingRoute).toBeUndefined();
  });
  it("témoin : course toujours suivie -> conservée", async () => {
    await seedTracked("b1", "drv-x", "in_progress");
    await refreshRidePool("b1");
    expect(await hasLoc("b1")).toBe(true);
    expect((await bk("b1")).trackingRoute).toBeTruthy();
  });
});

describe("purgeStaleRideLocations (tâche quotidienne)", () => {
  it("efface course terminée, chauffeur différent, course supprimée, position > 1 h ; garde le reste", async () => {
    await seedTracked("ok", "drv-1", "in_progress");
    await seedTracked("done", "drv-1", "completed");
    await seedTracked("other", "drv-2", "assigned");
    await seedLocation("other", "drv-1"); // le document n'est pas celui du chauffeur assigné
    await seedLocation("ghost", "drv-1"); // course inexistante
    await seedTracked("old", "drv-1", "assigned");
    await seedLocation("old", "drv-1", 2 * 3600 * 1000);

    const res = await purgeStaleRideLocations();
    expect(res.locations).toBe(4);
    expect(await hasLoc("ok")).toBe(true);
    expect((await bk("ok")).trackingRoute).toBeTruthy();
    for (const id of ["done", "other", "ghost", "old"]) expect(await hasLoc(id), id).toBe(false);
    expect((await bk("done")).trackingRoute).toBeUndefined();
  });

  it("efface un itinéraire orphelin (position déjà effacée) sur une course terminée, pas sur une course suivie", async () => {
    await seedTracked("live", "drv-1", "assigned");
    await seedTracked("orphan", "drv-1", "completed");
    await db().collection("rideLocations").doc("orphan").delete();
    const res = await purgeStaleRideLocations();
    expect(res.routes).toBe(1);
    expect((await bk("orphan")).trackingRoute).toBeUndefined();
    expect((await bk("live")).trackingRoute).toBeTruthy();
  });

  it("la tâche planifiée lance la purge et ne la lance qu'avec le secret", async () => {
    process.env.CRON_SECRET = "cron-secret-test";
    await seedTracked("done", "drv-1", "completed");
    const denied = await cron(new Request("http://localhost/api/cron/deferred-holds"));
    expect(denied.status).toBe(401);
    expect(await hasLoc("done")).toBe(true);
    const res = await cron(new Request("http://localhost/api/cron/deferred-holds", { headers: { authorization: "Bearer cron-secret-test" } }));
    expect(res.status).toBe(200);
    expect(await hasLoc("done")).toBe(false);
  });
});

describe("suppression de compte", () => {
  it("efface les positions écrites par le compte", async () => {
    const u = await createAuthUser(uniqueEmail("delacc"));
    await seedUserDoc(u.uid, { email: u.email, isAdmin: false });
    await seedLocation("reliquat", u.uid);
    await seedLocation("autre", "drv-9");
    const res = await deleteSelf(jsonRequest("/api/account/delete", { token: u.idToken }));
    expect(res.status).toBe(200);
    expect(await hasLoc("reliquat")).toBe(false);
    expect(await hasLoc("autre")).toBe(true);
  });

  it("une course pseudonymisée perd son itinéraire (liste blanche)", async () => {
    const u = await createAuthUser(uniqueEmail("delacc2"));
    await seedUserDoc(u.uid, { email: u.email, isAdmin: false });
    await db().collection("bookings").doc("b1").set({
      userId: u.uid, status: "completed", paymentStatus: "captured", prix: 80, depart: "10 Rue de Rivoli, 75001 Paris",
      arrivee: "Orly, 94390", trackingRoute: ROUTE, trackingRouteLock: { at: Timestamp.now(), count: 1 },
    });
    expect((await deleteSelf(jsonRequest("/api/account/delete", { token: u.idToken }))).status).toBe(200);
    const b = await bk("b1");
    expect(b.trackingRoute).toBeUndefined();
    expect(b.trackingRouteLock).toBeUndefined();
  });
});
