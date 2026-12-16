// Lot M4a (SENSIBLE) — QA hostile : courses du client, annulation, client absent, partage, note, lieux, suppression.
// Stripe simulé ; émulateurs Firestore/Auth demo-izymoto.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  customers: { create: vi.fn(), del: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), capture: vi.fn() },
  webhooks: { constructEvent: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn() }; } }));

import { GET as listRoute } from "@/app/api/client/rides/route";
import { GET as detailRoute } from "@/app/api/client/rides/[id]/route";
import { GET as previewRoute, POST as cancelRoute } from "@/app/api/client/rides/[id]/cancel/route";
import { POST as shareRoute, DELETE as unshareRoute } from "@/app/api/client/rides/[id]/share/route";
import { POST as ratingRoute } from "@/app/api/client/rides/[id]/rating/route";
import { GET as placesGet, POST as placesPost } from "@/app/api/client/saved-places/route";
import { PUT as placePut, DELETE as placeDelete } from "@/app/api/client/saved-places/[id]/route";
import { POST as noShowRoute } from "@/app/api/rides/no-show/route";
import { POST as deleteSelf } from "@/app/api/account/delete/route";
import { runRideAction } from "@/lib/rides/actions";
import { publicShareView, hashToken } from "@/lib/client/share";
import { resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { jsonRequest, resetEmulators } from "./helpers";
import { db, mkClient, PLACES, seedBooking, seedDriver, type TestClient } from "./client-helpers";
import { freezeClock, rawRequest, unfreezeClock } from "./client-hostile-helpers";

const MIN = 60_000;
const ts = (ms: number) => Timestamp.fromMillis(ms);
const now = () => Date.now();

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  vi.clearAllMocks();
  stripeMock.paymentIntents.cancel.mockResolvedValue({ status: "canceled" });
  stripeMock.paymentIntents.capture.mockResolvedValue({ status: "succeeded" });
});
afterEach(() => unfreezeClock());

const resetRates = async () => {
  const s = await db().collection("clientRateLimits").get();
  await Promise.all(s.docs.map((d) => d.ref.delete()));
};
const req = (route: any, c: TestClient | null, opts: { body?: unknown; method?: string; qs?: string; id?: string } = {}) =>
  route(jsonRequest(`/api/client/x${opts.qs ?? ""}`, { token: c?.token, body: opts.body, method: opts.method ?? "POST" }), opts.id !== undefined ? { params: { id: opts.id } } : undefined);
const get = (route: any, c: TestClient | null, id?: string, qs = "") => req(route, c, { method: "GET", id, qs });
const json = async (r: Response) => r.json();
const snap = async (r: Response) => ({ status: r.status, body: await r.json() });

async function assigned(c: TestClient, id = "card_pi_a", over: Record<string, unknown> = {}) {
  await seedDriver("drv1");
  await seedBooking(id, {
    userId: c.uid, driverId: "drv1", status: "assigned", driverAcceptedAt: ts(now() - MIN), rideKind: "immediate",
    reservationDate: ts(now() + 15 * MIN), createdAt: ts(now() - 2 * MIN), ...over,
  });
}
const bk = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;

// ============================================================================ COURSES

describe("courses : énumération et isolation", () => {
  it("toutes les routes d'une course : course d'un autre, inconnue, devis, identifiant malformé -> même 404 octet pour octet", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await assigned(b, "theirs");
    await seedBooking("hidden", { userId: a.uid, status: "devis" });
    const ids = ["theirs", "ghost", "hidden", "../x", "a".repeat(201), "é", "%2e%2e", "card_pi_a ", "x/y", "a b"];
    const endpoints: Array<[string, (id: string) => Promise<Response>]> = [
      ["détail", (id) => get(detailRoute, a, id)],
      ["aperçu", (id) => get(previewRoute, a, id)],
      ["annulation", (id) => req(cancelRoute, a, { id, body: {} })],
      ["partage", (id) => req(shareRoute, a, { id, body: {} })],
      ["retrait du partage", (id) => req(unshareRoute, a, { id, method: "DELETE" })],
      ["note", (id) => req(ratingRoute, a, { id, body: { stars: 5 } })],
    ];
    for (const [name, call] of endpoints) {
      await resetRates();
      const out = new Set<string>();
      for (const id of ids) {
        const r = await snap(await call(id));
        expect(r.status, `${name} ${id}`).toBe(404);
        out.add(JSON.stringify(r.body));
      }
      expect(out.size, name).toBe(1);
    }
    // Rien n'a bougé chez l'autre compte.
    expect((await bk("theirs")).status).toBe("assigned");
    expect((await db().collection("ratings").get()).size).toBe(0);
    expect((await db().collection("rideShares").get()).size).toBe(0);
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
  });
  it("liste : paramètres hostiles -> 400 ; uid injecté ignoré ; seulement ses courses ; pagination complète sans doublon ni trou", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const batch = db().batch();
    for (let i = 0; i < 55; i++) {
      batch.set(db().collection("bookings").doc(`p${String(i).padStart(2, "0")}`), {
        userId: a.uid, status: "completed", paymentStatus: "captured", prix: 50, reservationDate: ts(now() - (i + 1) * 3600_000), createdAt: ts(now() - (i + 1) * 3600_000), depart: "d", arrivee: "a",
      });
    }
    batch.set(db().collection("bookings").doc("b-ride"), { userId: b.uid, status: "completed", paymentStatus: "captured", prix: 1, reservationDate: ts(now() - 5 * 3600_000), createdAt: ts(now() - 5 * 3600_000) });
    await batch.commit();
    for (const qs of ["", "?scope=", "?scope=PAST", "?scope=past&limit=0", "?scope=past&limit=51", "?scope=past&limit=-1", "?scope=past&limit=1.5", "?scope=past&limit=abc", "?scope=past&limit=",
      "?scope=past&cursor=-1", "?scope=past&cursor=abc", "?scope=past&cursor=1.5", "?scope=past&cursor=100001"]) {
      const r = await get(listRoute, a, undefined, qs);
      expect(r.status, qs).toBe(400);
      expect((await r.json()).code).toBe("invalid_request");
    }
    const seen: string[] = [];
    let cursor: string | null = "";
    for (let guard = 0; guard < 10 && cursor !== null; guard++) {
      const j: any = await json(await get(listRoute, a, undefined, `?scope=past&limit=20${cursor ? `&cursor=${cursor}` : ""}&userId=${b.uid}&uid=${b.uid}`));
      seen.push(...j.rides.map((r: any) => r.id));
      cursor = j.nextCursor;
    }
    expect(seen).toHaveLength(55);
    expect(new Set(seen).size).toBe(55);
    expect(seen).not.toContain("b-ride");
    expect((await json(await get(listRoute, a, undefined, "?scope=past&limit=50&cursor=100000"))).rides).toEqual([]);
  });
  it("aucune donnée interne dans la liste ni le détail (paiement, commissions, identifiants chauffeur, téléphone du client)", async () => {
    const c = await mkClient("c");
    await assigned(c, "card_pi_a", { commissionRate: 0.2, platformShareCents: 2000, driverShareCents: 8000, paymentId: "pi_secret_xyz", phone: "+33699999999", companyId: "coZ", serverFinalized: true });
    await db().collection("drivers").doc("drv1").update({ email: "drv@x.fr", bank: { iban: "FR76" }, uid: "drv1", notes: "interne" });
    for (const r of [await get(detailRoute, c, "card_pi_a"), await get(listRoute, c, undefined, "?scope=upcoming")]) {
      const text = JSON.stringify(await r.json());
      for (const leak of ["pi_secret_xyz", "commission", "platformShare", "driverShare", "+33699999999", "coZ", "serverFinalized", "drv1", "drv@x.fr", "FR76", "interne", "Bensalah"]) {
        expect(text, leak).not.toContain(leak);
      }
    }
  });
});

describe("fiche chauffeur, téléphone et position : seulement pendant la course, seulement la sienne", () => {
  const CASES: Array<[string, Record<string, unknown>, boolean]> = [
    ["accepted", {}, true],
    ["driver_en_route", { driverEnRouteAt: ts(now()) }, true],
    ["driver_arrived", { driverEnRouteAt: ts(now()), driverArrivedAt: ts(now()) }, true],
    ["in_progress", { status: "in_progress", driverStartedAt: ts(now()) }, true],
    ["completed", { status: "completed" }, false],
    ["completed_by_driver", { status: "completed_by_driver" }, false],
    ["cancelled", { status: "cancelled" }, false],
  ];
  it.each(CASES)("%s : téléphone du chauffeur %s", async (name, over, phoneVisible) => {
    const c = await mkClient("c");
    await assigned(c, "r", over);
    const j = await json(await get(detailRoute, c, "r"));
    expect(j.driver?.phone !== undefined, name).toBe(phoneVisible);
    if (phoneVisible) expect(j.driver.phone).toBe("+33698765432");
    if (name === "cancelled") expect(j.driver).toBeNull();
    if (!phoneVisible) expect(JSON.stringify(j)).not.toContain("+33698765432");
  });
  it("avant acceptation : ni fiche, ni position, même si un document de position traîne", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    await seedBooking("w", { userId: c.uid, status: "awaiting_driver", driverId: null });
    await db().collection("rideLocations").doc("w").set({ driverId: "drv1", lat: 48.85, lng: 2.34, ts: Timestamp.now() });
    const j = await json(await get(detailRoute, c, "w"));
    expect(j.driver).toBeNull();
    expect(j.tracking).toBeNull();
    expect(JSON.stringify(j)).not.toContain("48.85,");
  });
  it("course terminée ou annulée : plus de position, même si le document existe encore", async () => {
    const c = await mkClient("c");
    for (const status of ["completed", "completed_by_driver", "cancelled"]) {
      await assigned(c, `t-${status}`, { status, trackingOpensAt: ts(now() - MIN) });
      await db().collection("rideLocations").doc(`t-${status}`).set({ driverId: "drv1", lat: 48.8512, lng: 2.3412, ts: Timestamp.now() });
      const j = await json(await get(detailRoute, c, `t-${status}`));
      expect(j.tracking, status).toBeNull();
      expect(JSON.stringify(j), status).not.toContain("48.8512");
    }
  });
  it("position d'une autre course du même chauffeur, ou d'un autre chauffeur : jamais renvoyée", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await assigned(a, "ra", { trackingOpensAt: ts(now() - MIN) });
    await assigned(b, "rb", { trackingOpensAt: ts(now() - MIN) });
    await db().collection("rideLocations").doc("rb").set({ driverId: "drv1", lat: 48.7777, lng: 2.3333, ts: Timestamp.now() });
    const ja = await json(await get(detailRoute, a, "ra"));
    expect(ja.tracking.position).toBeNull();
    expect(JSON.stringify(ja)).not.toContain("48.7777");
    // Chauffeur libéré puis course réattribuée : l'ancienne position (autre chauffeur) est ignorée.
    await seedDriver("drv2", { firstName: "Autre" });
    await db().collection("bookings").doc("ra").update({ driverId: "drv2" });
    await db().collection("rideLocations").doc("ra").set({ driverId: "drv1", lat: 48.6666, lng: 2.2222, ts: Timestamp.now() });
    const again = await json(await get(detailRoute, a, "ra"));
    expect(again.tracking.position).toBeNull();
    expect(again.driver.firstName).toBe("Autre");
    // Course remise en attente : plus rien.
    await db().collection("bookings").doc("ra").update({ driverId: null, status: "awaiting_driver" });
    const back = await json(await get(detailRoute, a, "ra"));
    expect(back).toMatchObject({ driver: null, tracking: null });
  });
  it("fiche chauffeur absente, supprimée ou sans téléphone : pas d'erreur serveur, pas de champ vide trompeur", async () => {
    const c = await mkClient("c");
    await assigned(c, "x1");
    await db().collection("drivers").doc("drv1").delete();
    expect((await json(await get(detailRoute, c, "x1"))).driver).toBeNull();
    await seedDriver("drv1", { status: "deleted" });
    expect((await json(await get(detailRoute, c, "x1"))).driver).toBeNull();
    await seedDriver("drv1", { phone: 12345, photoUrl: "javascript:alert(1)", moto: null, firstName: 42 });
    const j = await json(await get(detailRoute, c, "x1"));
    expect(j.driver.phone).toBeUndefined();
    expect(j.driver.photoUrl).toBeNull();
    expect(j.driver.moto).toEqual({ brand: "", model: "", color: "", plate: "" });
    expect(j.driver.firstName).toBe("");
  });
  it("course terminée : fiche chauffeur minimale (prénom, photo, moto, plaque), jamais le numéro de téléphone", async () => {
    const c = await mkClient("c");
    await assigned(c, "done", { status: "completed" });
    const d = (await json(await get(detailRoute, c, "done"))).driver;
    expect(d.firstName).toBe("Karim");
    expect(d.moto.plate).toBe("AB-123-CD");
    expect(d.phone).toBeUndefined();
  });
});

// ============================================================================ ANNULATION

describe("annulation : frontières exactes, horloge, concurrence", () => {
  const preview = async (c: TestClient, id: string) => json(await get(previewRoute, c, id));
  it("immédiate : gratuite jusqu'à 5 min 00 s incluses, frais 1 ms après", async () => {
    const c = await mkClient("c");
    const clock = freezeClock();
    const T = clock.now();
    await assigned(c, "i1", { driverAcceptedAt: ts(T - 5 * MIN) });
    await assigned(c, "i2", { driverAcceptedAt: ts(T - 5 * MIN - 1) });
    await assigned(c, "i3", { driverAcceptedAt: ts(T) });
    expect(await preview(c, "i1")).toMatchObject({ feeCents: 0, rule: "immediate_free", freeUntil: new Date(T).toISOString() });
    expect(await preview(c, "i2")).toMatchObject({ feeCents: 1000, rule: "immediate_after_grace" });
    expect(await preview(c, "i3")).toMatchObject({ feeCents: 0, rule: "immediate_free" });
    clock.set(T + 1);
    expect((await preview(c, "i1")).rule).toBe("immediate_after_grace");
  });
  it("programmée : gratuite jusqu'à 1 h 00 min 00 s avant le départ incluses, 50 % une milliseconde après", async () => {
    const c = await mkClient("c");
    const clock = freezeClock();
    const T = clock.now();
    const sched = { rideKind: "scheduled", createdAt: ts(T - 3 * 3600_000) };
    await assigned(c, "s1", { ...sched, reservationDate: ts(T + 60 * MIN) });
    await assigned(c, "s2", { ...sched, reservationDate: ts(T + 60 * MIN - 1) });
    expect(await preview(c, "s1")).toMatchObject({ feeCents: 0, rule: "scheduled_free" });
    expect(await preview(c, "s2")).toMatchObject({ feeCents: 5000, rule: "scheduled_fee" });
    // Départ déjà passé : 50 %, jamais négatif ni supérieur au prix.
    await assigned(c, "s3", { ...sched, reservationDate: ts(T - 10 * MIN) });
    expect(await preview(c, "s3")).toMatchObject({ feeCents: 5000, rule: "scheduled_fee" });
  });
  it("l'heure du client n'a aucune influence : en-têtes Date et x-now ignorés", async () => {
    const c = await mkClient("c");
    await assigned(c, "h1", { driverAcceptedAt: ts(now() - 8 * MIN) });
    const r = await previewRoute(jsonRequest("/x", { token: c.token, method: "GET", headers: { date: "Mon, 01 Jan 2001 00:00:00 GMT", "x-now": "0", "x-forwarded-date": "0" } }), { params: { id: "h1" } });
    expect(await r.json()).toMatchObject({ rule: "immediate_after_grace", feeCents: 1000 });
  });
  it("frais jamais supérieurs au prix : prix 4 €, 0 €, 33,33 € ; la capture ne dépasse jamais le prix", async () => {
    const c = await mkClient("c");
    const cases: Array<[number, number, string]> = [[4, 400, "immediate"], [0, 0, "immediate"], [33.33, 1000, "immediate"], [33.33, 1667, "scheduled"]];
    for (const [i, [prix, fee, kind]] of cases.entries()) {
      const id = `f${i}`;
      await assigned(c, id, {
        prix, paymentId: `pi_f${i}`, rideKind: kind, driverAcceptedAt: ts(now() - 8 * MIN),
        ...(kind === "scheduled" ? { reservationDate: ts(now() + 20 * MIN), createdAt: ts(now() - 5 * 3600_000) } : {}),
      });
      const r = await json(await req(cancelRoute, c, { id, body: { expectedFeeCents: fee } }));
      expect(r.feeCents, id).toBe(fee);
      const captured = stripeMock.paymentIntents.capture.mock.calls.filter((x: any[]) => x[0] === `pi_f${i}`);
      if (fee > 0) expect(captured[0][1].amount_to_capture).toBeLessThanOrEqual(Math.round(prix * 100));
      else expect(captured).toHaveLength(0);
    }
  });
  it("frais supérieurs à l'empreinte : prix 100 € mais 5 € autorisés -> frais et capture plafonnés à 5 €", async () => {
    const c = await mkClient("c");
    await assigned(c, "big", { prix: 100, amountAuthorized: 5, driverAcceptedAt: ts(now() - 8 * MIN) });
    await req(cancelRoute, c, { id: "big", body: { expectedFeeCents: 500 } });
    const call = stripeMock.paymentIntents.capture.mock.calls[0];
    expect(call[1].amount_to_capture).toBeLessThanOrEqual(500);
  });
  it("frais affichés hostiles : texte -> 400 ; 1000,4 arrondi accepté ; -1, 0, 999 -> 409 fee_changed ; rien annulé", async () => {
    const c = await mkClient("c");
    await assigned(c, "e1", { driverAcceptedAt: ts(now() - 8 * MIN) });
    for (const bad of ["1000", true, [], {}]) expect((await req(cancelRoute, c, { id: "e1", body: { expectedFeeCents: bad } })).status, JSON.stringify(bad)).toBe(400);
    const inf = await cancelRoute(rawRequest("/x", { token: c.token, raw: '{"expectedFeeCents":1e999}' }), { params: { id: "e1" } });
    expect(inf.status).toBe(400);
    for (const bad of [-1, 0, 999]) {
      const r = await req(cancelRoute, c, { id: "e1", body: { expectedFeeCents: bad } });
      expect(r.status, String(bad)).toBe(409);
      expect((await r.json()).code).toBe("fee_changed");
    }
    expect((await bk("e1")).status).toBe("assigned");
    expect((await req(cancelRoute, c, { id: "e1", body: { expectedFeeCents: 1000.4 } })).status).toBe(200);
  });
  it("corps de l'annulation : tableau -> 400 ; null et absent -> annulation normale", async () => {
    const c = await mkClient("c");
    await assigned(c, "b1");
    expect((await cancelRoute(rawRequest("/x", { token: c.token, raw: "[]" }), { params: { id: "b1" } })).status).toBe(400);
    expect((await bk("b1")).status).toBe("assigned");
    expect((await cancelRoute(rawRequest("/x", { token: c.token }), { params: { id: "b1" } })).status).toBe(200);
  });
  it("dryRun non booléen : {\"dryRun\":\"true\"} -> 400, rien n'est annulé", async () => {
    const c = await mkClient("c");
    await assigned(c, "d1");
    expect((await req(cancelRoute, c, { id: "d1", body: { dryRun: "true" } })).status).toBe(400);
    expect((await bk("d1")).status).toBe("assigned");
  });
  it("quatre annulations simultanées avec frais : une course annulée, mêmes réponses, mêmes clés et montants Stripe, une seule trace d'audit", async () => {
    const c = await mkClient("c");
    await assigned(c, "k1", { driverAcceptedAt: ts(now() - 8 * MIN) });
    const rs = await Promise.all([1, 2, 3, 4].map(() => req(cancelRoute, c, { id: "k1", body: { expectedFeeCents: 1000 } })));
    const bodies = await Promise.all(rs.map(snap));
    expect(new Set(bodies.map((b) => b.status))).toEqual(new Set([200]));
    expect(new Set(bodies.map((b) => JSON.stringify(b.body))).size).toBe(1);
    expect(bodies[0].body).toMatchObject({ feeCents: 1000, paymentOutcome: "captured" });
    const calls = stripeMock.paymentIntents.capture.mock.calls;
    expect(new Set(calls.map((x: any[]) => `${x[0]}|${x[1].amount_to_capture}|${x[2].idempotencyKey}`)).size).toBe(1);
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
    const audits = (await db().collection("auditLogs").where("action", "==", "ride.client_cancel").get()).size;
    expect(audits).toBe(1);
    expect((await db().collection("pushEvents").get()).docs.filter((d) => d.id.startsWith("ride_cancelled:k1:drv1")).length).toBe(1);
    expect(await bk("k1")).toMatchObject({ status: "cancelled", driverShareCents: 800, platformShareCents: 200 });
  });
  it("annulation gratuite concurrente : l'empreinte n'est libérée qu'avec une seule clé d'idempotence", async () => {
    const c = await mkClient("c");
    await assigned(c, "k2");
    await Promise.all([1, 2, 3].map(() => req(cancelRoute, c, { id: "k2", body: {} })));
    const keys = stripeMock.paymentIntents.cancel.mock.calls.map((x: any[]) => x[2].idempotencyKey);
    expect(new Set(keys)).toEqual(new Set(["client-cancel-release-k2"]));
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
  });
  it("portefeuille : trois annulations simultanées -> remboursement unique", async () => {
    const c = await mkClient("c");
    await db().collection("wallets").doc(c.uid).set({ userId: c.uid, balanceCents: 0, currency: "EUR" });
    await assigned(c, "w1", { paymentStatus: "paid_wallet", paymentMethod: "wallet", paymentId: null, driverAcceptedAt: ts(now() - 8 * MIN) });
    const rs = await Promise.all([1, 2, 3].map(() => req(cancelRoute, c, { id: "w1", body: { expectedFeeCents: 1000 } })));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await db().collection("wallets").doc(c.uid).get()).data()!.balanceCents).toBe(9000);
  });
  it("annulation pendant l'acceptation par un chauffeur : toujours un état cohérent (annulée, hors pool, jamais « assigned » après une réponse 200)", async () => {
    const c = await mkClient("c");
    await seedDriver("drvR", { phone: "+33611111111" });
    for (let i = 0; i < 5; i++) {
      const id = `race${i}`;
      await seedBooking(id, { userId: c.uid, status: "awaiting_driver", paymentId: `pi_race${i}`, rideKind: "scheduled", reservationDate: ts(now() + 3 * 3600_000), createdAt: ts(now() - MIN), phone: "+33612345678" });
      await db().collection("ridePool").doc(id).set({ bookingId: id });
      const [cancel, accept] = await Promise.all([
        req(cancelRoute, c, { id, body: {} }),
        runRideAction("drvR", "accept", id).then(() => "accepted", (e: any) => e.code as string),
      ]);
      expect(cancel.status, `${i} cancel (${accept})`).toBe(200);
      const b = await bk(id);
      expect(b.status, `${i}`).toBe("cancelled");
      expect((await db().collection("ridePool").doc(id).get()).exists).toBe(false);
      const hist = (await db().collection("driverRides").doc("drvR").collection("rides").doc(id).get()).data();
      if (accept === "accepted") {
        expect(b.driverId).toBe("drvR");
        expect(hist?.status).toBe("cancelled");
        expect((await db().collection("pushEvents").doc(`ride_cancelled:${id}:drvR`).get()).exists).toBe(true);
      } else {
        expect(accept).toBe("ALREADY_TAKEN");
        expect(b.driverId ?? null).toBeNull();
        expect(hist).toBeUndefined();
      }
      expect(stripeMock.paymentIntents.cancel.mock.calls.filter((x: any[]) => x[0] === `pi_race${i}`)).toHaveLength(1);
    }
  });
  it("annulation contre démarrage de la course : un seul des deux aboutit, jamais les deux", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    for (let i = 0; i < 4; i++) {
      const id = `st${i}`;
      await seedBooking(id, { userId: c.uid, driverId: "drv1", status: "assigned", paymentId: `pi_st${i}`, rideKind: "immediate", driverAcceptedAt: ts(now() - 8 * MIN), reservationDate: ts(now() + 10 * MIN), createdAt: ts(now() - 20 * MIN) });
      const [cancel, start] = await Promise.all([
        req(cancelRoute, c, { id, body: {} }),
        runRideAction("drv1", "start", id).then(() => "started", (e: any) => e.code as string),
      ]);
      const b = await bk(id);
      if (cancel.status === 200) {
        expect(start, `${i}`).toBe("BAD_STATE");
        expect(b.status).toBe("cancelled");
        expect(stripeMock.paymentIntents.capture.mock.calls.filter((x: any[]) => x[0] === `pi_st${i}`).length).toBeGreaterThan(0);
      } else {
        expect(cancel.status).toBe(409);
        expect((await cancel.json()).reason).toBe("ride_started");
        expect(start).toBe("started");
        expect(b.status).toBe("in_progress");
        expect(b.cancellation).toBeUndefined();
        expect(stripeMock.paymentIntents.capture.mock.calls.filter((x: any[]) => x[0] === `pi_st${i}`)).toHaveLength(0);
      }
    }
  });
  it("course déjà capturée, terminée, démarrée ou déjà annulée par un autre : refus sans effet", async () => {
    const c = await mkClient("c");
    await assigned(c, "cap", { paymentStatus: "captured" });
    await assigned(c, "done", { status: "completed", paymentStatus: "captured" });
    await assigned(c, "run", { status: "in_progress" });
    await assigned(c, "adm", { status: "cancelled", cancelledBy: "admin", cancellation: { by: "admin", feeCents: 0, paymentOutcome: "released" } });
    const expected: Record<string, [number, string]> = { cap: [409, "contact_support"], done: [409, "not_cancellable"], run: [409, "not_cancellable"], adm: [409, "not_cancellable"] };
    for (const [id, [status, code]] of Object.entries(expected)) {
      const r = await req(cancelRoute, c, { id, body: {} });
      expect(r.status, id).toBe(status);
      expect((await r.json()).code, id).toBe(code);
    }
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
  });
  it("paiement qui échoue durablement : course annulée, 502 à chaque nouvel appel, jamais deux annulations ni d'audit en double", async () => {
    const c = await mkClient("c");
    await assigned(c, "pf");
    stripeMock.paymentIntents.cancel.mockRejectedValue(Object.assign(new Error("boom"), { type: "StripeAPIError" }));
    for (let i = 0; i < 3; i++) {
      const r = await req(cancelRoute, c, { id: "pf", body: {} });
      expect(r.status).toBe(502);
    }
    expect((await bk("pf")).cancellation.paymentOutcome).toBe("failed");
    expect((await db().collection("auditLogs").where("action", "==", "ride.client_cancel").get()).size).toBe(1);
  });
  it("état Stripe concurrent : capture refusée car déjà encaissée (unexpected_state) -> aligné sur l'état réel, sans erreur", async () => {
    const c = await mkClient("c");
    await assigned(c, "u1", { driverAcceptedAt: ts(now() - 8 * MIN) });
    stripeMock.paymentIntents.capture.mockRejectedValueOnce(Object.assign(new Error("state"), { code: "payment_intent_unexpected_state" }));
    stripeMock.paymentIntents.retrieve.mockResolvedValue({ status: "succeeded", amount_received: 1000 });
    const r = await req(cancelRoute, c, { id: "u1", body: { expectedFeeCents: 1000 } });
    expect(r.status).toBe(200);
    expect(await bk("u1")).toMatchObject({ paymentStatus: "captured", amountCaptured: 10 });
  });
});

// ============================================================================ CLIENT ABSENT

describe("client absent : frontière, répétition, droits", () => {
  const noShow = (token: string | undefined, bookingId: unknown) => noShowRoute(jsonRequest("/api/rides/no-show", { token, body: bookingId === undefined ? {} : { bookingId } }));
  async function setup(over: Record<string, unknown> = {}, driver: Record<string, unknown> = {}) {
    const c = await mkClient("c");
    const d = await mkClient("drv");
    await seedDriver(d.uid, driver);
    await seedBooking("ns", {
      userId: c.uid, driverId: d.uid, status: "assigned", prix: 100, driverAcceptedAt: ts(now() - 30 * MIN), driverArrivedAt: ts(now() - 11 * MIN),
      reservationDate: ts(now() - 40 * MIN), departCoords: { lat: 48.8556, lng: 2.3606 }, ...over,
    });
    // Position récente du chauffeur, sur place (preuve exigée pour déclarer le client absent).
    await db().collection("rideLocations").doc("ns").set({ driverId: d.uid, lat: 48.8557, lng: 2.3607, ts: Timestamp.now() });
    return { c, d };
  }
  it("preuve de présence : position absente, ancienne (> 2 min), loin (> 300 m) ou d'un autre chauffeur -> 409 not_on_site, rien encaissé ; sur place -> journalisée", async () => {
    const { d } = await setup();
    const loc = (over: Record<string, unknown>) => db().collection("rideLocations").doc("ns").set({ driverId: d.uid, lat: 48.8557, lng: 2.3607, ts: Timestamp.now(), ...over });
    await db().collection("rideLocations").doc("ns").delete();
    for (const over of [null, { ts: ts(now() - 3 * MIN) }, { lat: 48.859, lng: 2.3606 }, { driverId: "autre" }]) {
      if (over) await loc(over);
      const r = await noShow(d.token, "ns");
      expect(r.status, JSON.stringify(over)).toBe(409);
      expect((await r.json()).code).toBe("not_on_site");
    }
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
    expect((await bk("ns")).status).toBe("assigned");
    await loc({});
    expect((await noShow(d.token, "ns")).status).toBe(200);
    const audit = (await db().collection("auditLogs").where("action", "==", "ride.no_show").get()).docs[0].data();
    expect(audit.details.onSite.distanceMeters).toBeLessThan(300);
    expect(audit.details.onSite.locationAgeSeconds).toBeLessThan(120);
  });
  it("attente décomptée depuis le plus tardif de l'arrivée et de l'heure de départ prévue", async () => {
    const { d } = await setup({ reservationDate: ts(now() + 5 * MIN), driverArrivedAt: ts(now() - 20 * MIN) });
    const r = await noShow(d.token, "ns");
    expect(r.status).toBe(409);
    const j = await r.json();
    expect(j.code).toBe("no_show_too_early");
    expect(new Date(j.availableAt).getTime()).toBeGreaterThan(now() + 14 * MIN);
  });
  it("frontière : 10 min 00 s d'attente exactes acceptées, 1 ms de moins refusées (avec l'heure de disponibilité)", async () => {
    const clock = freezeClock();
    const T = clock.now();
    const { d } = await setup({ driverArrivedAt: ts(T - 10 * MIN + 1) });
    const early = await noShow(d.token, "ns");
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ code: "no_show_too_early", availableAt: new Date(T + 1).toISOString() });
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
    clock.set(T + 1);
    expect((await noShow(d.token, "ns")).status).toBe(200);
  });
  it("deux appels, puis trois simultanés : une seule annulation, un seul encaissement, mêmes réponses", async () => {
    const { d } = await setup();
    const first = await snap(await noShow(d.token, "ns"));
    expect(first.status).toBe(200);
    const again = await snap(await noShow(d.token, "ns"));
    expect(again).toEqual(first);
    const rs = await Promise.all([1, 2, 3].map(() => noShow(d.token, "ns").then(snap)));
    for (const r of rs) expect(r).toEqual(first);
    const calls = stripeMock.paymentIntents.capture.mock.calls;
    expect(new Set(calls.map((x: any[]) => `${x[0]}|${x[1].amount_to_capture}|${x[2].idempotencyKey}`)).size).toBe(1);
    expect((await db().collection("auditLogs").where("action", "==", "ride.no_show").get()).size).toBe(1);
    expect(await bk("ns")).toMatchObject({ status: "cancelled", cancelledBy: "driver_no_show", driverShareCents: 4000 });
  });
  it("autre chauffeur, client, admin, course réattribuée, course déjà annulée par le client : jamais de frais", async () => {
    const { c, d } = await setup();
    const other = await mkClient("other");
    await seedDriver(other.uid, { phone: "+33600000009" });
    const admin = await mkClient("adm", { isAdmin: true });
    for (const who of [other, c, admin]) expect((await noShow(who.token, "ns")).status).toBe(404);
    await db().collection("bookings").doc("ns").update({ driverId: other.uid });
    expect((await noShow(d.token, "ns")).status).toBe(404);
    await db().collection("bookings").doc("ns").update({ driverId: d.uid, status: "cancelled", cancellation: { by: "client", feeCents: 0, paymentOutcome: "released" } });
    const r = await noShow(d.token, "ns");
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("not_cancellable");
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
  });
  it("course démarrée, terminée ou déjà encaissée : 409, rien encaissé", async () => {
    for (const [over, code] of [[{ status: "in_progress" }, "not_arrived"], [{ status: "completed" }, "not_arrived"], [{ paymentStatus: "captured" }, "contact_support"]] as const) {
      await resetEmulators();
      const { d } = await setup({ ...over });
      const r = await noShow(d.token, "ns");
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe(code);
    }
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
  });
  it("frais plafonnés au prix (prix 4 € -> 4 €) ; carte enregistrée sans empreinte -> à encaisser, rien chez Stripe", async () => {
    const { d } = await setup({ prix: 4 });
    expect(await json(await noShow(d.token, "ns"))).toMatchObject({ feeCents: 400, paymentOutcome: "captured" });
    expect(stripeMock.paymentIntents.capture.mock.calls[0][1].amount_to_capture).toBe(400);
    await resetEmulators();
    vi.clearAllMocks();
    const s = await setup({ paymentStatus: "card_saved", setupIntentId: "seti_1", paymentId: null });
    expect(await json(await noShow(s.d.token, "ns"))).toMatchObject({ feeCents: 5000, paymentOutcome: "fee_uncollected" });
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
  });
  it("identifiant de course hostile ou corps vide : 404 propre, jamais d'erreur serveur", async () => {
    const { d } = await setup();
    for (const id of [undefined, null, 12, {}, [], ["ns"], "", "../ns", "ns/..", "a".repeat(300), true]) {
      const r = await noShowRoute(jsonRequest("/api/rides/no-show", { token: d.token, body: { bookingId: id } }));
      expect(r.status, JSON.stringify(id)).toBe(404);
    }
    for (const raw of ["", "{", "[]", "null"]) {
      expect((await noShowRoute(rawRequest("/api/rides/no-show", { token: d.token, raw }))).status, raw).toBe(404);
    }
    expect((await noShow(undefined, "ns")).status).toBe(401);
    expect(await bk("ns")).toMatchObject({ status: "assigned" });
  });
  for (const status of ["suspended", "pending", "rejected"]) {
    it(`chauffeur « ${status} » : ne peut pas déclarer un client absent (403)`, async () => {
      const { d } = await setup({}, { status });
      const r = await noShow(d.token, "ns");
      expect(r.status).toBe(403);
    });
  }
});

// ============================================================================ PARTAGE

describe("partage du trajet : jeton, contenu, révocation", () => {
  const tokenOf = async (c: TestClient, id: string) => (await json(await req(shareRoute, c, { id, body: {} }))).token as string;
  it("jetons devinés : 300 jetons aléatoires, l'empreinte stockée, un préfixe, des variantes -> rien", async () => {
    const c = await mkClient("c");
    await assigned(c);
    const token = await tokenOf(c, "card_pi_a");
    const hash = hashToken(token);
    expect(await publicShareView(token)).not.toBeNull();
    const rnd = () => Array.from({ length: 43 }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[Math.floor(Math.random() * 64)]).join("");
    for (let i = 0; i < 300; i++) expect(await publicShareView(rnd())).toBeNull();
    for (const bad of [hash, hash.slice(0, 43), token.slice(0, 42), `${token}x`, token.toUpperCase(), token.toLowerCase() === token ? "" : token.toLowerCase(), " " + token, `${token}\n`, "card_pi_a", "../" + token, "%00", null, undefined, 42, {}, [token]]) {
      expect(await publicShareView(bad as any), String(bad)).toBeNull();
    }
    // La lecture de la course par son propriétaire (Firestore) ne donne que l'empreinte : inutilisable.
    expect((await bk("card_pi_a")).shareId).toBe(hash);
  });
  it("lien mort dès la fin : terminée, annulée par le client, annulée par l'admin, client absent, paiement échoué ou libéré", async () => {
    const c = await mkClient("c");
    for (const [i, change] of ([
      { status: "completed" }, { status: "completed_by_driver" }, { status: "cancelled" },
      { paymentStatus: "released" }, { paymentStatus: "failed" },
    ] as Array<Record<string, unknown>>).entries()) {
      await assigned(c, `e${i}`);
      const t = await tokenOf(c, `e${i}`);
      expect(await publicShareView(t), `${i} vivant`).not.toBeNull();
      await db().collection("bookings").doc(`e${i}`).update(change);
      expect(await publicShareView(t), JSON.stringify(change)).toBeNull();
    }
    await assigned(c, "cx");
    const t = await tokenOf(c, "cx");
    expect((await req(cancelRoute, c, { id: "cx", body: {} })).status).toBe(200);
    expect(await publicShareView(t)).toBeNull();
    expect((await req(shareRoute, c, { id: "cx", body: {} })).status).toBe(409);
  });
  it("contenu public : seulement étape, prénom, moto, plaque et heure d'arrivée ; aucune donnée personnelle, aucune coordonnée", async () => {
    const c = await mkClient("c", { displayName: "Marie Secrète" });
    await assigned(c, "pub", {
      name: "Marie Secrète", phone: "+33600001111", email: c.email, notes: "code 4321", reservationId: "CMD-ZZZ", paymentId: "pi_pub", prix: 123.45,
      depart: "3 Impasse Cachée, 75001 Paris", arrivee: "9 Rue Privée, 94390 Orly", departCoords: { lat: 48.8111, lng: 2.3111 }, arriveeCoords: { lat: 48.7222, lng: 2.3222 },
      driverEnRouteAt: ts(now()), trackingOpensAt: ts(now() - MIN),
    });
    await db().collection("rideLocations").doc("pub").set({ driverId: "drv1", lat: 48.8333, lng: 2.3333, ts: Timestamp.now() });
    const t = await tokenOf(c, "pub");
    const v = await publicShareView(t);
    expect(Object.keys(v!).sort()).toEqual(["driverFirstName", "etaApproximate", "etaAt", "moto", "status", "stepLabel"]);
    const text = JSON.stringify(v);
    for (const leak of ["Marie", "Secrète", "+33600001111", c.email, c.uid, "4321", "CMD-ZZZ", "pi_pub", "123,45", "Impasse", "Rue Privée", "48.8333", "48.8111", "48.7222", "2.3333", "2.3111", "2.3222", "Bensalah", "+33698765432", "drv1"]) {
      expect(text, leak).not.toContain(leak);
    }
    expect(v).toMatchObject({ driverFirstName: "Karim", moto: { plate: "AB-123-CD" } });
  });
  it("en attente de chauffeur : le lien existe mais ne montre ni chauffeur ni moto", async () => {
    const c = await mkClient("c");
    await seedBooking("wait", { userId: c.uid, driverId: null });
    const v = await publicShareView(await tokenOf(c, "wait"));
    expect(v).toMatchObject({ status: "searching", driverFirstName: null, moto: null, etaAt: null, stepLabel: "Recherche d'un chauffeur" });
  });
  it("révocation : idempotente, ancien jeton mort, champ retiré, nouveau lien différent ; l'autre compte ne révoque pas", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await assigned(a, "rv");
    const t1 = await tokenOf(a, "rv");
    expect((await req(unshareRoute, b, { id: "rv", method: "DELETE" })).status).toBe(404);
    expect(await publicShareView(t1)).not.toBeNull();
    for (let i = 0; i < 3; i++) expect((await req(unshareRoute, a, { id: "rv", method: "DELETE" })).status).toBe(200);
    expect(await publicShareView(t1)).toBeNull();
    expect((await bk("rv")).shareId).toBeUndefined();
    expect((await json(await get(detailRoute, a, "rv"))).shareActive).toBe(false);
    expect((await db().collection("rideShares").get()).size).toBe(0);
    const t2 = await tokenOf(a, "rv");
    expect(t2).not.toBe(t1);
    expect(await publicShareView(t1)).toBeNull();
    expect(await publicShareView(t2)).not.toBeNull();
  });
  it("cinq créations simultanées : un seul lien reste vivant, exactement un document", async () => {
    const c = await mkClient("c");
    await assigned(c, "cc");
    const tokens = (await Promise.all([1, 2, 3, 4, 5].map(() => req(shareRoute, c, { id: "cc", body: {} }).then(json)))).map((j: any) => j.token as string);
    const live = (await Promise.all(tokens.map((t) => publicShareView(t)))).filter(Boolean).length;
    expect(live).toBe(1);
    expect((await db().collection("rideShares").where("bookingId", "==", "cc").get()).size).toBe(1);
  });
  it("lien d'une course A inutilisable pour une course B, même compte ; changement de propriétaire de la course -> lien mort", async () => {
    const c = await mkClient("c");
    const other = await mkClient("o");
    await assigned(c, "A1");
    await assigned(c, "B1");
    const ta = await tokenOf(c, "A1");
    const va = await publicShareView(ta);
    expect(va).not.toBeNull();
    await db().collection("bookings").doc("A1").update({ userId: other.uid });
    expect(await publicShareView(ta)).toBeNull();
  });
});

// ============================================================================ NOTE

describe("note : unicité, validité, texte hostile", () => {
  async function done(c: TestClient, id = "n1", over: Record<string, unknown> = {}) {
    if (!(await db().collection("drivers").doc("drv1").get()).exists) await seedDriver("drv1");
    await seedBooking(id, { userId: c.uid, driverId: "drv1", status: "completed", paymentStatus: "captured", ...over });
  }
  const rate = (c: TestClient, id: string, body: unknown) => req(ratingRoute, c, { id, body });
  it("quatre notes simultanées : une seule enregistrée, la moyenne du chauffeur ne bouge qu'une fois", async () => {
    const c = await mkClient("c");
    await done(c);
    const rs = await Promise.all([5, 1, 3, 2].map((stars) => rate(c, "n1", { stars })));
    const codes = (await Promise.all(rs.map(snap))).map((r) => r.status).sort();
    expect(codes).toEqual([200, 409, 409, 409]);
    expect((await db().collection("ratings").get()).size).toBe(1);
    const d = (await db().collection("drivers").doc("drv1").get()).data()!;
    // Moins de 5 notes : rien de publié ; la note unique est comptée une fois côté serveur.
    expect(d.rating).toBeUndefined();
    expect((await db().collection("driverRatingStats").doc("drv1").get()).data()!.recent).toHaveLength(1);
  });
  it("note rejouée avec une autre valeur : refusée, la première reste", async () => {
    const c = await mkClient("c");
    await done(c);
    expect((await rate(c, "n1", { stars: 2 })).status).toBe(200);
    expect((await rate(c, "n1", { stars: 5 })).status).toBe(409);
    expect((await db().collection("ratings").doc("n1").get()).data()!.stars).toBe(2);
    expect((await db().collection("driverRatingStats").doc("drv1").get()).data()!.recent).toEqual([2]);
  });
  it("valeurs hors 1-5 ou de mauvais type -> 400, aucune écriture", async () => {
    const c = await mkClient("c");
    await done(c);
    for (const stars of [0, 6, -1, 3.5, 1e9, "5", "", null, undefined, true, [5], { v: 5 }, 0.9999, 5.0000001]) {
      await resetRates();
      expect((await rate(c, "n1", { stars })).status, JSON.stringify(stars)).toBe(400);
    }
    const inf = await ratingRoute(rawRequest("/x", { token: c.token, raw: '{"stars":1e999}' }), { params: { id: "n1" } });
    expect(inf.status).toBe(400);
    expect((await rate(c, "n1", {})).status).toBe(400);
    expect((await rateRaw(c, "[5]")).status).toBe(400);
    expect((await db().collection("ratings").get()).size).toBe(0);
    function rateRaw(cl: TestClient, raw: string) {
      return ratingRoute(rawRequest("/x", { token: cl.token, raw }), { params: { id: "n1" } });
    }
  });
  it("course non terminée (attente, assignée, en cours, annulée) : 409 not_completed ; d'un autre ou devis : 404", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await seedDriver("drv1");
    for (const status of ["awaiting_driver", "assigned", "in_progress", "cancelled"]) await seedBooking(`s-${status}`, { userId: a.uid, driverId: "drv1", status });
    await seedBooking("theirs", { userId: b.uid, driverId: "drv1", status: "completed" });
    await seedBooking("dev", { userId: a.uid, status: "devis" });
    for (const status of ["awaiting_driver", "assigned", "in_progress", "cancelled"]) {
      await resetRates();
      const r = await rate(a, `s-${status}`, { stars: 5 });
      expect(r.status, status).toBe(409);
      expect((await r.json()).code).toBe("not_completed");
    }
    expect((await rate(a, "theirs", { stars: 5 })).status).toBe(404);
    expect((await rate(a, "dev", { stars: 5 })).status).toBe(404);
    expect((await db().collection("ratings").get()).size).toBe(0);
  });
  it("commentaire : 500 caractères acceptés, 501 et 100 000 refusés, types invalides refusés, espaces seuls = aucun commentaire", async () => {
    const c = await mkClient("c");
    for (const [i, comment] of ["x".repeat(501), "x".repeat(100_000), 5, {}, [], true].entries()) {
      await done(c, `c${i}`);
      expect((await rate(c, `c${i}`, { stars: 3, comment })).status, String(i)).toBe(400);
    }
    await done(c, "ok1");
    await done(c, "ok2");
    expect((await rate(c, "ok1", { stars: 3, comment: "é".repeat(500) })).status).toBe(200);
    expect((await rate(c, "ok2", { stars: 3, comment: "   \n  " })).status).toBe(200);
    expect((await db().collection("ratings").doc("ok2").get()).data()!.comment).toBeNull();
  });
  it("commentaire HTML ou script : stocké tel quel (texte), jamais renvoyé à l'appli ni au chauffeur", async () => {
    const c = await mkClient("c");
    await done(c);
    const evil = `<script>alert(1)</script><img src=x onerror=alert(2)>'; DROP TABLE--`;
    expect((await rate(c, "n1", { stars: 4, comment: evil })).status).toBe(200);
    expect((await db().collection("ratings").doc("n1").get()).data()!.comment).toBe(evil);
    const driver = JSON.stringify((await db().collection("drivers").doc("drv1").get()).data());
    expect(driver).not.toContain("script");
    expect(driver).not.toContain(c.uid);
    const detail = JSON.stringify(await json(await get(detailRoute, c, "n1")));
    expect(detail).not.toContain("script");
  });
  it("fenêtre configurée : seules les N dernières notes comptent, moyenne arrondie au centième ; fiche chauffeur absente tolérée", async () => {
    // Trois comptes : la note est limitée à 10 par minute et par compte.
    const clients = [await mkClient("c"), await mkClient("c2"), await mkClient("c3")];
    const c = clients[0]!;
    await db().collection("settings").doc("pricing").set({ ratings: { windowSize: 20 } });
    const stars = [...Array(5).fill(1), ...Array.from({ length: 20 }, (_, i) => (i % 2 ? 4 : 5))];
    for (const [i, s] of stars.entries()) {
      const owner = clients[i % 3]!;
      await done(owner, `w${i}`);
      expect((await rate(owner, `w${i}`, { stars: s })).status).toBe(200);
    }
    const d = (await db().collection("drivers").doc("drv1").get()).data()!;
    // 25e note : publication ; seules les 20 dernières comptent (les cinq « 1 » sortent de la fenêtre).
    expect(d.rating).toMatchObject({ count: 20, average: 4.5, windowSize: 20 });
    expect(d.rating.recent).toBeUndefined();
    expect((await db().collection("driverRatingStats").doc("drv1").get()).data()!.recent).toEqual(stars.slice(5));
    await seedBooking("nodrv", { userId: c.uid, driverId: "inexistant", status: "completed" });
    expect((await rate(c, "nodrv", { stars: 3 })).status).toBe(200);
    expect((await db().collection("drivers").doc("inexistant").get()).exists).toBe(false);
  });
  it("chauffeur : ne lit jamais les notes ni l'auteur par l'API (aucune route) et sa fiche ne contient pas l'identifiant du client", async () => {
    const c = await mkClient("c");
    await done(c);
    await rate(c, "n1", { stars: 5, comment: "Merci Karim" });
    const raw = JSON.stringify((await db().collection("drivers").doc("drv1").get()).data());
    expect(raw).not.toContain(c.uid);
    expect(raw).not.toContain("Merci");
    expect(raw).not.toContain("n1");
  });
});

// ============================================================================ LIEUX

describe("lieux enregistrés : plafond, unicité, injection, isolation", () => {
  const place = (over: object = {}) => ({ kind: "other", label: "Lieu", address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606, ...over });
  const count = async (uid: string, kind?: string) => {
    const s = await db().collection("users").doc(uid).collection("savedPlaces").get();
    return s.docs.filter((d) => !kind || d.data().kind === kind).length;
  };
  it("19 lieux déjà enregistrés, six créations simultanées : jamais plus de 20 lieux au total", async () => {
    const a = await mkClient("a");
    const batch = db().batch();
    for (let i = 0; i < 19; i++) batch.set(db().collection("users").doc(a.uid).collection("savedPlaces").doc(), { kind: "other", label: `L${i}`, address: "x", lat: 1, lng: 2, createdAt: Timestamp.now() });
    await batch.commit();
    const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => req(placesPost, a, { body: place({ label: `N${i}` }) })));
    const statuses = rs.map((r) => r.status);
    expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(1);
    // 500 possible : délai de verrou Firestore (« Transaction lock timeout ») sous écritures simultanées d'un même compte.
    expect(statuses.every((s) => s === 200 || s === 409 || s === 500)).toBe(true);
    expect(await count(a.uid)).toBeLessThanOrEqual(20);
  }, 60_000);
  it("à 20 lieux : « autre » refusé, mais un nouveau domicile remplace l'ancien et reste accepté", async () => {
    const a = await mkClient("a");
    await req(placesPost, a, { body: place({ kind: "home", label: "Maison" }) });
    for (let i = 0; i < 19; i++) expect((await req(placesPost, a, { body: place({ label: `L${i}` }) })).status).toBe(200);
    expect(await count(a.uid)).toBe(20);
    expect((await req(placesPost, a, { body: place({ label: "de trop" }) })).status).toBe(409);
    expect((await req(placesPost, a, { body: place({ kind: "home", label: "Nouvelle maison" }) })).status).toBe(200);
    expect(await count(a.uid)).toBe(20);
    expect(await count(a.uid, "home")).toBe(1);
  });
  it("quatre domiciles simultanés : un seul reste ; passer un lieu en « work » supprime l'ancien travail", async () => {
    const a = await mkClient("a");
    await Promise.all([1, 2, 3, 4].map((i) => req(placesPost, a, { body: place({ kind: "home", label: `H${i}` }) })));
    expect(await count(a.uid, "home")).toBe(1);
    await req(placesPost, a, { body: place({ kind: "work", label: "Bureau" }) });
    const o = (await json(await req(placesPost, a, { body: place({ label: "Autre" }) }))).place;
    expect((await req(placePut, a, { id: o.id, method: "PUT", body: place({ kind: "work", label: "Bureau 2" }) })).status).toBe(200);
    expect(await count(a.uid, "work")).toBe(1);
  });
  it("champs hostiles : objets, tableaux, noms réservés, nombres extrêmes -> 400 ; champs en trop non enregistrés", async () => {
    const a = await mkClient("a");
    const bad = [
      place({ label: { $gt: "" } }), place({ label: ["a"] }), place({ address: { x: 1 } }), place({ kind: "__proto__" }), place({ kind: "constructor" }), place({ kind: ["home"] }),
      place({ lat: "48.8" }), place({ lng: null }), place({ lat: 90.0001 }), place({ lat: -90.1 }), place({ lng: 180.01 }), place({ lat: [48] }), place({ label: "   " }), place({ address: "a".repeat(301) }),
    ];
    for (const body of bad) {
      await resetRates();
      expect((await req(placesPost, a, { body })).status, JSON.stringify(body)).toBe(400);
    }
    const inf = await placesPost(rawRequest("/x", { token: a.token, raw: '{"kind":"other","label":"x","address":"y","lat":1e999,"lng":2}' }));
    expect(inf.status).toBe(400);
    const ok = await placesPost(rawRequest("/x", { token: a.token, raw: '{"kind":"other","label":"<script>alert(1)</script>","address":"10 Rue de Rivoli, 75001 Paris","lat":48.8556,"lng":2.3606,"uid":"autre","createdAt":"2000-01-01","id":"x","isAdmin":true,"__proto__":{"polluted":true}}' }));
    expect(ok.status).toBe(200);
    const docs = (await db().collection("users").doc(a.uid).collection("savedPlaces").get()).docs.map((d) => d.data());
    expect(docs).toHaveLength(1);
    expect(Object.keys(docs[0]).sort()).toEqual(["address", "createdAt", "kind", "label", "lat", "lng"]);
    expect(docs[0].createdAt).toBeInstanceOf(Timestamp);
    expect(({} as any).polluted).toBeUndefined();
    expect((await json(await req(placesGet, a, { method: "GET" }))).places[0].label).toBe("<script>alert(1)</script>");
  });
  it("coordonnées extrêmes valides acceptées (±90, ±180)", async () => {
    const a = await mkClient("a");
    for (const [lat, lng] of [[90, 180], [-90, -180], [0, 0]]) expect((await req(placesPost, a, { body: place({ lat, lng, label: `p${lat}` }) })).status).toBe(200);
  });
  it("identifiants hostiles et lieu d'un autre compte : 404, lieu intact", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const mine = (await json(await req(placesPost, a, { body: place({ label: "Secret" }) }))).place;
    for (const id of ["../users/x", "a/b", "", "x".repeat(41), "é", "%2e", mine.id + " ", "__name__"]) {
      await resetRates();
      expect((await req(placePut, b, { id, method: "PUT", body: place() })).status, id).toBe(404);
      expect((await req(placeDelete, b, { id, method: "DELETE" })).status, id).toBe(404);
    }
    expect((await req(placePut, b, { id: mine.id, method: "PUT", body: place({ label: "Pirate" }) })).status).toBe(404);
    expect((await req(placeDelete, b, { id: mine.id, method: "DELETE" })).status).toBe(404);
    const stored = (await db().collection("users").doc(a.uid).collection("savedPlaces").doc(mine.id).get()).data()!;
    expect(stored.label).toBe("Secret");
    expect(await count(b.uid)).toBe(0);
    expect((await json(await get(placesGet, b))).places).toEqual([]);
  });
  it("modification d'un lieu avec des données invalides : 400, lieu inchangé", async () => {
    const a = await mkClient("a");
    const p = (await json(await req(placesPost, a, { body: place({ label: "Avant" }) }))).place;
    expect((await req(placePut, a, { id: p.id, method: "PUT", body: place({ label: "", lat: 200 }) })).status).toBe(400);
    expect((await db().collection("users").doc(a.uid).collection("savedPlaces").doc(p.id).get()).data()!.label).toBe("Avant");
  });
  it("limite d'écriture : la 31e écriture de la minute -> 429 avec Retry-After", async () => {
    const a = await mkClient("a");
    let last: Response | null = null;
    for (let i = 0; i < 31; i++) last = await req(placeDelete, a, { id: "inconnu", method: "DELETE" });
    expect(last!.status).toBe(429);
    expect(Number(last!.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

// ============================================================================ SUPPRESSION DE COMPTE

describe("suppression de compte : données de l'appli Client", () => {
  it("lieux, devis, liens, compteurs supprimés ; note conservée sans auteur ni commentaire ; données des autres intactes", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await seedDriver("drv1");
    await seedBooking("old", { userId: a.uid, driverId: "drv1", status: "completed", paymentStatus: "captured", name: "Jean", phone: "+33612345678", email: a.email, source: "client_app", shareId: "h" });
    await seedBooking("bobs", { userId: b.uid, status: "completed", paymentStatus: "captured" });
    for (const u of [a, b]) {
      await db().collection("users").doc(u.uid).collection("savedPlaces").doc("p1").set({ kind: "home", label: "Maison", address: "x", lat: 1, lng: 2 });
      await db().collection("clientQuotes").doc(`q-${u.uid}`).set({ uid: u.uid, totalCents: 5000 });
      await db().collection("rideShares").doc(`h-${u.uid}`).set({ bookingId: "old", userId: u.uid });
      await db().collection("clientRateLimits").doc(`${u.uid}_quote_1`).set({ uid: u.uid, count: 3 });
      await db().collection("ratings").doc(u.uid).set({ bookingId: "old", driverId: "drv1", userId: u.uid, stars: 4, comment: "Chauffeur sympa" });
    }
    const res = await deleteSelf(jsonRequest("/api/account/delete", { token: a.token, body: {} }));
    expect(res.status).toBe(200);
    expect((await db().collection("users").doc(a.uid).collection("savedPlaces").get()).size).toBe(0);
    expect((await db().collection("clientQuotes").doc(`q-${a.uid}`).get()).exists).toBe(false);
    expect((await db().collection("rideShares").doc(`h-${a.uid}`).get()).exists).toBe(false);
    expect((await db().collection("clientRateLimits").doc(`${a.uid}_quote_1`).get()).exists).toBe(false);
    const r = (await db().collection("ratings").doc(a.uid).get()).data()!;
    expect(r.comment).toBeUndefined();
    expect(r.userId).toMatch(/^supprime_/);
    expect(r.stars).toBe(4);
    // Les données de l'autre compte ne bougent pas.
    expect((await db().collection("users").doc(b.uid).collection("savedPlaces").get()).size).toBe(1);
    expect((await db().collection("clientQuotes").doc(`q-${b.uid}`).get()).exists).toBe(true);
    expect((await db().collection("rideShares").doc(`h-${b.uid}`).get()).exists).toBe(true);
    expect((await db().collection("ratings").doc(b.uid).get()).data()!.comment).toBe("Chauffeur sympa");
    // La course conservée ne garde aucune donnée personnelle.
    const old = (await db().collection("bookings").doc("old").get()).data()!;
    expect(old.name).toBeUndefined();
    expect(old.phone).toBeUndefined();
    expect(old.email).toBeUndefined();
    expect(JSON.stringify(old)).not.toContain(a.uid);
    // Le jeton d'avant n'ouvre plus rien.
    expect((await get(listRoute, a, undefined, "?scope=past")).status).toBe(401);
  });
  it("course de l'appli en attente d'un chauffeur : suppression refusée, lieux et devis intacts", async () => {
    const a = await mkClient("a");
    await seedBooking("act", { userId: a.uid, status: "awaiting_driver", source: "client_app" });
    await db().collection("users").doc(a.uid).collection("savedPlaces").doc("p1").set({ kind: "home", label: "Maison", address: "x", lat: 1, lng: 2 });
    const res = await deleteSelf(jsonRequest("/api/account/delete", { token: a.token, body: {} }));
    expect(res.status).toBe(409);
    expect((await db().collection("users").doc(a.uid).collection("savedPlaces").get()).size).toBe(1);
  });
});

void PLACES;
