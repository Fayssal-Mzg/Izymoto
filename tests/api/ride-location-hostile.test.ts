// QA M3b : effacement de la position, scénarios hostiles. Admin SDK + émulateurs.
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
import { POST as deleteSelf } from "@/app/api/account/delete/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { deleteDriverLocations, purgeStaleRideLocations, STALE_LOCATION_MS } from "@/lib/rides/location";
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
const seedLocation = (id: string, driverId: string, ageMs = 1000) =>
  db().collection("rideLocations").doc(id).set({
    driverId, lat: 48.85, lng: 2.35, heading: 90, speed: 10, accuracy: 8, ts: Timestamp.fromMillis(Date.now() - ageMs),
  });
async function seedTracked(id: string, driverId: string, status = "assigned", over: Record<string, unknown> = {}) {
  await db().collection("bookings").doc(id).set({
    userId: "passager-1", status, driverId, paymentStatus: "captured", prix: 80, reservationId: `CMD-${id}`,
    depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Aéroport d'Orly, 94390 Orly",
    reservationDate: Timestamp.fromMillis(Date.now() + 86400000), createdAt: Timestamp.now(),
    trackingRoute: ROUTE, trackingRouteLock: { at: Timestamp.now(), count: 1 }, ...over,
  });
  await seedLocation(id, driverId);
}
const hasLoc = async (id: string) => (await db().collection("rideLocations").doc(id).get()).exists;
const bk = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;
const ride = (action: string, token: string, body: Record<string, unknown>) =>
  ridesRoute(jsonRequest(`/api/rides/${action}`, { token, body }), { params: { action } });

beforeEach(async () => {
  await resetEmulators();
  process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = "demo-izymoto.appspot.com";
  for (const fn of Object.values(stripeMock.paymentIntents)) fn.mockReset();
});

describe("libération puis réacceptation", () => {
  it("release par A, accept par B : aucune position ni itinéraire hérités, B repart propre", async () => {
    const a = await mkDriver("a");
    const b = await mkDriver("b");
    await seedTracked("b1", a.uid, "assigned");
    expect((await ride("release", a.token, { bookingId: "b1", reason: "Panne" })).status).toBe(200);
    expect(await hasLoc("b1")).toBe(false);
    expect((await ride("accept", b.token, { bookingId: "b1" })).status).toBe(200);
    const doc = await bk("b1");
    expect(doc.driverId).toBe(b.uid);
    expect(doc.trackingRoute).toBeUndefined();
    expect(doc.trackingRouteLock?.count).toBe(1); // le plafond de calculs vaut pour toute la course (décision 4)
    expect(await hasLoc("b1")).toBe(false);
  });
  it("position tardive écrite par A après release (règles contournées ici) : l'acceptation par B l'efface", async () => {
    const a = await mkDriver("a");
    const b = await mkDriver("b");
    await seedTracked("b1", a.uid, "assigned");
    expect((await ride("release", a.token, { bookingId: "b1", reason: "Panne" })).status).toBe(200);
    await seedLocation("b1", a.uid, 100); // écriture en vol de A
    expect((await ride("accept", b.token, { bookingId: "b1" })).status).toBe(200);
    expect(await hasLoc("b1")).toBe(false);
  });
  it("double release (idempotence) : 2e appel refusé sans résurrection de données", async () => {
    const a = await mkDriver("a");
    await seedTracked("b1", a.uid, "assigned");
    expect((await ride("release", a.token, { bookingId: "b1", reason: "Panne" })).status).toBe(200);
    const second = await ride("release", a.token, { bookingId: "b1", reason: "Panne" });
    expect(second.status).toBeGreaterThanOrEqual(400);
    expect(await hasLoc("b1")).toBe(false);
  });
  it("double complete : 2e appel sans effet, position toujours absente", async () => {
    const a = await mkDriver("a");
    await seedTracked("b1", a.uid, "in_progress");
    expect((await ride("complete", a.token, { bookingId: "b1" })).status).toBe(200);
    await ride("complete", a.token, { bookingId: "b1" });
    expect(await hasLoc("b1")).toBe(false);
    expect((await bk("b1")).status).toBe("completed_by_driver");
  });
  it("un autre chauffeur ne peut pas terminer la course de A : position de A conservée", async () => {
    const a = await mkDriver("a");
    const b = await mkDriver("b");
    await seedTracked("b1", a.uid, "in_progress");
    const r = await ride("complete", b.token, { bookingId: "b1" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(await hasLoc("b1")).toBe(true);
    expect((await bk("b1")).trackingRoute).toBeTruthy();
  });
});

describe("suppression de compte", () => {
  it("chauffeur avec plusieurs reliquats : tous effacés, ceux des autres conservés", async () => {
    const d = await mkDriver("d");
    for (const id of ["r1", "r2", "r3"]) await seedLocation(id, d.uid);
    await seedLocation("autre", "drv-9");
    const res = await deleteSelf(jsonRequest("/api/account/delete", { token: d.token }));
    expect(res.status).toBe(200);
    for (const id of ["r1", "r2", "r3"]) expect(await hasLoc(id), id).toBe(false);
    expect(await hasLoc("autre")).toBe(true);
  });
  it("chauffeur avec course assignée non encaissée : suppression refusée, position conservée (rien d'effacé à moitié)", async () => {
    const d = await mkDriver("d");
    await seedTracked("b1", d.uid, "assigned", { paymentStatus: "authorized" });
    const res = await deleteSelf(jsonRequest("/api/account/delete", { token: d.token }));
    expect(res.status).toBe(409);
    expect(await hasLoc("b1")).toBe(true);
  });
  // it.fails : défaut connu, voir rapport QA. La suppression du compte chauffeur efface la position mais laisse
  // `trackingRoute` (dont le premier point est la position du chauffeur) sur la course restée in_progress.
  it("chauffeur supprimé avec course assignée ET encaissée : position effacée ; vérifie l'état de la course restante", async () => {
    const d = await mkDriver("d");
    await seedTracked("b1", d.uid, "in_progress", { paymentStatus: "captured" });
    const res = await deleteSelf(jsonRequest("/api/account/delete", { token: d.token }));
    expect(res.status).toBe(200);
    expect(await hasLoc("b1")).toBe(false);
    const b = await bk("b1");
    // La course est pseudonymisée côté chauffeur mais reste « in_progress » : l'itinéraire en cache
    // et le verrou ne devraient pas survivre sans position (signalé au rapport si présents).
    expect(b.trackingRoute).toBeUndefined();
  });
  it("client avec course active : suppression refusée, position et itinéraire de la course conservés", async () => {
    const u = await createAuthUser(uniqueEmail("cl"));
    await seedUserDoc(u.uid, { email: u.email, isAdmin: false });
    await seedTracked("b1", "drv-1", "assigned", { userId: u.uid });
    const res = await deleteSelf(jsonRequest("/api/account/delete", { token: u.idToken }));
    expect(res.status).toBe(409);
    expect(await hasLoc("b1")).toBe(true);
  });
  it("client supprimé après course terminée : itinéraire retiré, aucune position résiduelle liée à sa course", async () => {
    const u = await createAuthUser(uniqueEmail("cl2"));
    await seedUserDoc(u.uid, { email: u.email, isAdmin: false });
    await seedTracked("b1", "drv-1", "completed", { userId: u.uid }); // reliquat de position (webhook)
    const res = await deleteSelf(jsonRequest("/api/account/delete", { token: u.idToken }));
    expect(res.status).toBe(200);
    expect((await bk("b1")).trackingRoute).toBeUndefined();
    // La position (du chauffeur, pas du client) d'une course terminée reste jusqu'à la purge quotidienne : illisible (règles).
    expect(await hasLoc("b1")).toBe(true);
    await purgeStaleRideLocations();
    expect(await hasLoc("b1")).toBe(false);
  });
  it("deleteDriverLocations : uid vide ou inexistant n'efface rien ; plus de 400 documents", async () => {
    await seedLocation("x1", "drv-1");
    expect(await deleteDriverLocations("inconnu")).toBe(0);
    expect(await hasLoc("x1")).toBe(true);
    const batch = db().batch();
    for (let i = 0; i < 450; i++) batch.set(db().collection("rideLocations").doc(`m${i}`), { driverId: "gros", lat: 1, lng: 1, ts: Timestamp.now() });
    await batch.commit();
    expect(await deleteDriverLocations("gros")).toBe(450);
    expect((await db().collection("rideLocations").where("driverId", "==", "gros").get()).size).toBe(0);
    expect(await hasLoc("x1")).toBe(true);
  });
});

describe("purgeStaleRideLocations hostile", () => {
  it("ts ancien et course ENCORE suivie : position effacée, itinéraire et course conservés", async () => {
    await seedTracked("b1", "drv-1", "in_progress");
    await seedLocation("b1", "drv-1", 2 * 3600 * 1000);
    const r = await purgeStaleRideLocations();
    expect(r.locations).toBe(1);
    expect(await hasLoc("b1")).toBe(false);
    const b = await bk("b1");
    expect(b.status).toBe("in_progress");
    expect(b.trackingRoute).toBeTruthy();
  });
  it("frontière : ts à 59 min conservé, à > 1 h effacé (horloge injectée)", async () => {
    await seedTracked("fresh", "drv-1", "assigned");
    await seedLocation("fresh", "drv-1", STALE_LOCATION_MS - 60_000);
    await seedTracked("old", "drv-1", "assigned");
    await seedLocation("old", "drv-1", STALE_LOCATION_MS + 1000);
    await purgeStaleRideLocations();
    expect(await hasLoc("fresh")).toBe(true);
    expect(await hasLoc("old")).toBe(false);
  });
  it("ts absent ou de mauvais type : considéré abandonné, effacé sans exception", async () => {
    await seedTracked("t1", "drv-1", "assigned");
    await db().collection("rideLocations").doc("t1").set({ driverId: "drv-1", lat: 1, lng: 1 });
    await seedTracked("t2", "drv-1", "assigned");
    await db().collection("rideLocations").doc("t2").set({ driverId: "drv-1", lat: 1, lng: 1, ts: "hier" });
    await expect(purgeStaleRideLocations()).resolves.toBeDefined();
    expect(await hasLoc("t1")).toBe(false);
    expect(await hasLoc("t2")).toBe(false);
  });
  it("idempotente : 2e passage sans effet ; base vide sans erreur", async () => {
    await expect(purgeStaleRideLocations()).resolves.toEqual({ locations: 0, routes: 0 });
    await seedTracked("done", "drv-1", "completed");
    const first = await purgeStaleRideLocations();
    expect(first.locations).toBe(1);
    expect(await purgeStaleRideLocations()).toEqual({ locations: 0, routes: 0 });
  });
  it("purge concurrente avec une transition : position d'une course suivie fraîche jamais effacée", async () => {
    await seedTracked("live", "drv-1", "in_progress");
    await Promise.all([purgeStaleRideLocations(), purgeStaleRideLocations(), purgeStaleRideLocations()]);
    expect(await hasLoc("live")).toBe(true);
    expect((await bk("live")).trackingRoute).toBeTruthy();
  });
  it("course dont le chauffeur a changé (réassignation hors transaction) : position de l'ancien effacée", async () => {
    await seedTracked("b1", "drv-2", "assigned");
    await seedLocation("b1", "drv-1");
    await purgeStaleRideLocations();
    expect(await hasLoc("b1")).toBe(false);
  });
  it("course terminée avec route mais sans verrou : route effacée ; course sans route ni position : intacte", async () => {
    await seedTracked("c1", "drv-1", "cancelled", { trackingRouteLock: null });
    await db().collection("bookings").doc("c2").set({ userId: "u", status: "completed", driverId: "drv-1", prix: 10 });
    await purgeStaleRideLocations();
    expect((await bk("c1")).trackingRoute).toBeUndefined();
    expect((await bk("c2")).prix).toBe(10);
  });
});
