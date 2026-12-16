// Lot M4e, aller-retour 1 : annulation automatique faute de chauffeur (D-038), frais à confirmer,
// limite de débit des pages publiques, téléphone du chauffeur en E.164. Stripe simulé ; émulateurs demo-izymoto.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  customers: { create: vi.fn(), del: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), capture: vi.fn() },
  setupIntents: { retrieve: vi.fn() },
  webhooks: { constructEvent: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn() }; } }));

import { GET as detailRoute } from "@/app/api/client/rides/[id]/route";
import { GET as listRoute } from "@/app/api/client/rides/route";
import { POST as cancelRoute } from "@/app/api/client/rides/[id]/cancel/route";
import { POST as shareRoute } from "@/app/api/client/rides/[id]/share/route";
import { GET as vueRoute } from "@/app/t/[token]/vue/route";
import { GET as cronRoute } from "@/app/api/cron/expire-rides/route";
import { clientMessage } from "@/lib/push/events";
import { expiryDeadlineMs, isExpiredNoDriver } from "@/lib/client/expire";
import { placeDeferredHold } from "@/lib/payments/deferredHold";
import { runRideAction, RideActionError } from "@/lib/rides/actions";
import { resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { jsonRequest, resetEmulators } from "./helpers";
import { freezeClock, unfreezeClock } from "./client-hostile-helpers";
import { db, mkClient, seedBooking, seedDriver, type TestClient } from "./client-helpers";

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
afterEach(() => {
  vi.unstubAllEnvs();
  unfreezeClock();
});

const req = (route: any, c: TestClient | null, opts: { body?: unknown; method?: string; id?: string; qs?: string } = {}) =>
  route(jsonRequest(`/api/client/x${opts.qs ?? ""}`, { token: c?.token, body: opts.body, method: opts.method ?? "POST" }), opts.id !== undefined ? { params: { id: opts.id } } : undefined);
const get = (route: any, c: TestClient | null, id?: string, qs = "") => req(route, c, { method: "GET", id, qs });
const bk = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;
const pushKeys = async () => (await db().collection("pushEvents").get()).docs.map((d) => d.id);

// Course de l'appli Client en attente d'un chauffeur.
async function waiting(c: TestClient, id: string, over: Record<string, unknown> = {}) {
  await seedBooking(id, {
    userId: c.uid, status: "awaiting_driver", driverId: null, source: "client_app", rideKind: "immediate", paymentId: `pi_${id}`,
    createdAt: ts(now() - 11 * MIN), reservationDate: ts(now() - 10 * MIN), ...over,
  });
  await db().collection("ridePool").doc(id).set({ bookingId: id });
}

describe("D-038 : annulation automatique faute de chauffeur", () => {
  it("règle d'échéance : immédiate = commande + 10 min ; réservation = heure prévue ; autres courses non concernées", () => {
    const t = now();
    const base = { source: "client_app", status: "awaiting_driver", driverId: null, paymentStatus: "authorized" };
    expect(expiryDeadlineMs({ ...base, rideKind: "immediate", createdAt: ts(t), reservationDate: ts(t + 2 * MIN) })).toBe(t + 10 * MIN);
    expect(expiryDeadlineMs({ ...base, rideKind: "scheduled", createdAt: ts(t), reservationDate: ts(t + 5 * 24 * 60 * MIN) })).toBe(t + 5 * 24 * 60 * MIN);
    expect(isExpiredNoDriver({ ...base, rideKind: "immediate", createdAt: ts(t - 9 * MIN - 59_000) }, t)).toBe(false);
    expect(isExpiredNoDriver({ ...base, rideKind: "immediate", createdAt: ts(t - 10 * MIN) }, t)).toBe(true);
    for (const other of [{ source: "web" }, { source: undefined }, { driverId: "drv1" }, { status: "assigned" }, { status: "cancelled" }, { paymentStatus: "released" }, { paymentStatus: "failed" }]) {
      expect(isExpiredNoDriver({ ...base, rideKind: "immediate", createdAt: ts(t - 60 * MIN), ...other }, t), JSON.stringify(other)).toBe(false);
    }
    expect(isExpiredNoDriver(undefined, t)).toBe(false);
  });

  it("lecture de la course : après 10 min sans chauffeur -> annulée sans frais, empreinte libérée, hors du pool, client prévenu une fois", async () => {
    const c = await mkClient("c");
    await waiting(c, "w1");
    const r = await get(detailRoute, c, "w1");
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.ride.status).toBe("cancelled");
    expect(j.ride.cancellation).toMatchObject({ by: "no_driver", feeCents: 0, paymentOutcome: "released" });
    expect(j.driver).toBeNull();
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledTimes(1);
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
    const b = await bk("w1");
    expect(b).toMatchObject({ status: "cancelled", paymentStatus: "released", cancelledBy: "no_driver" });
    expect((await db().collection("ridePool").doc("w1").get()).exists).toBe(false);
    expect(await pushKeys()).toContain("ride_cancelled:w1:0");
    // Idempotent : relire ne refait ni libération ni notification.
    await get(detailRoute, c, "w1");
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledTimes(1);
    expect((await pushKeys()).filter((k) => k.startsWith("ride_cancelled:w1"))).toHaveLength(1);
    expect(clientMessage("ride_cancelled", "w1", b).body).toBe("Aucun chauffeur disponible. Aucune somme n'est débitée.");
    const audits = (await db().collection("auditLogs").where("bookingId", "==", "w1").get()).docs.map((d) => d.data().action);
    expect(audits).toEqual(["ride.expire_no_driver"]);
  });

  it("avant l'échéance : rien ne change ; réservation : annulée seulement une fois l'heure prévue passée", async () => {
    const c = await mkClient("c");
    await waiting(c, "early", { createdAt: ts(now() - 9 * MIN), reservationDate: ts(now() + MIN) });
    await waiting(c, "sched", { rideKind: "scheduled", createdAt: ts(now() - 5 * 24 * 3600_000), reservationDate: ts(now() + 30 * MIN) });
    await waiting(c, "schedPast", { rideKind: "scheduled", createdAt: ts(now() - 5 * 24 * 3600_000), reservationDate: ts(now() - MIN), paymentStatus: "card_saved", paymentId: null, setupIntentId: "seti_1" });
    expect((await (await get(detailRoute, c, "early")).json()).ride.status).toBe("searching");
    expect((await (await get(detailRoute, c, "sched")).json()).ride.status).toBe("searching");
    const past = await (await get(detailRoute, c, "schedPast")).json();
    expect(past.ride.status).toBe("cancelled");
    expect(past.ride.cancellation.by).toBe("no_driver");
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled(); // carte enregistrée : aucune empreinte à libérer
    expect((await bk("early")).status).toBe("awaiting_driver");
  });

  it("une course avec chauffeur, une course du site ou d'un autre compte n'est jamais annulée par la lecture", async () => {
    const c = await mkClient("c");
    const other = await mkClient("o");
    await seedDriver("drv1");
    await seedBooking("assigned1", { userId: c.uid, status: "assigned", driverId: "drv1", source: "client_app", createdAt: ts(now() - 60 * MIN), driverAcceptedAt: ts(now() - 50 * MIN) });
    await waiting(c, "site1", { source: "web" });
    await waiting(other, "theirs");
    expect((await (await get(detailRoute, c, "assigned1")).json()).ride.status).toBe("accepted");
    expect((await (await get(detailRoute, c, "site1")).json()).ride.status).toBe("searching");
    expect((await get(detailRoute, c, "theirs")).status).toBe(404);
    expect((await bk("theirs")).status).toBe("awaiting_driver");
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it("liste : les courses échues sont annulées à la lecture", async () => {
    const c = await mkClient("c");
    await waiting(c, "l1");
    await waiting(c, "l2", { createdAt: ts(now() - MIN), reservationDate: ts(now() + 5 * MIN) });
    const up = await (await get(listRoute, c, undefined, "?scope=upcoming")).json();
    expect(up.rides.map((r: any) => r.id)).toEqual(["l2"]);
    const past = await (await get(listRoute, c, undefined, "?scope=past")).json();
    expect(past.rides.map((r: any) => r.id)).toEqual(["l1"]);
    expect(past.rides[0]).toMatchObject({ status: "cancelled", cancellationFeeCents: 0 });
  });

  it("un chauffeur ne peut plus accepter une course échue : 409 EXPIRED, puis la course est annulée sans frais", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    await waiting(c, "x1");
    await expect(runRideAction("drv1", "accept", "x1")).rejects.toMatchObject({ status: 409, code: "EXPIRED" });
    const b = await bk("x1");
    expect(b).toMatchObject({ status: "cancelled", cancelledBy: "no_driver" });
    expect(b.driverId ?? null).toBeNull();
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledTimes(1);
    await expect(runRideAction("drv1", "accept", "x1")).rejects.toBeInstanceOf(RideActionError);
  });

  it("une course non échue reste acceptable (suite Chauffeur inchangée)", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    await waiting(c, "ok1", { createdAt: ts(now() - 2 * MIN), reservationDate: ts(now() + MIN) });
    await expect(runRideAction("drv1", "accept", "ok1")).resolves.toEqual({ status: "assigned" });
  });

  it("paiement mixte, empreinte déjà encaissée ou source autre que l'appli : jamais annulées automatiquement", async () => {
    const c = await mkClient("c");
    await waiting(c, "hyb", { paymentMethod: "hybrid" });
    await waiting(c, "cap", { paymentStatus: "captured" });
    expect((await (await get(detailRoute, c, "hyb")).json()).ride.status).toBe("searching");
    expect((await (await get(detailRoute, c, "cap")).json()).ride.status).toBe("searching");
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
  });

  it("reprise d'empreinte différée en panne sur une course annulée entre-temps : elle ne repasse pas à card_saved", async () => {
    const c = await mkClient("c");
    await seedBooking("dh", {
      userId: c.uid, status: "awaiting_driver", source: "client_app", deferredHold: true, paymentStatus: "card_saved", setupIntentId: "seti_dh",
      prix: 50, createdAt: ts(now() - MIN), reservationDate: ts(now() + 3 * 3600_000),
    });
    stripeMock.setupIntents.retrieve.mockImplementation(async () => {
      await db().collection("bookings").doc("dh").update({ status: "cancelled" });
      throw new Error("panne");
    });
    expect(await placeDeferredHold("dh")).toBe("retry");
    expect(await bk("dh")).toMatchObject({ status: "cancelled", paymentStatus: "hold_in_progress", holdLockUntil: null });
  });

  describe("tâche /api/cron/expire-rides", () => {
    const call = (auth?: string) => cronRoute(new Request("http://localhost/api/cron/expire-rides", { headers: auth ? { authorization: auth } : {} }));
    it("refusée sans secret, avec un mauvais secret, ou si CRON_SECRET n'est pas configuré", async () => {
      vi.stubEnv("CRON_SECRET", "s3cret");
      expect((await call()).status).toBe(401);
      expect((await call("Bearer faux")).status).toBe(401);
      vi.stubEnv("CRON_SECRET", "");
      expect((await call("Bearer ")).status).toBe(401);
    });
    it("annule les courses échues, laisse les autres, est idempotente", async () => {
      vi.stubEnv("CRON_SECRET", "s3cret");
      const c = await mkClient("c");
      await waiting(c, "c1");
      await waiting(c, "c2");
      await waiting(c, "fresh", { createdAt: ts(now() - MIN), reservationDate: ts(now() + 5 * MIN) });
      const first = await call("Bearer s3cret");
      expect(first.status).toBe(200);
      expect(await first.json()).toEqual({ checked: 2, expired: 2 });
      expect((await bk("c1")).status).toBe("cancelled");
      expect((await bk("fresh")).status).toBe("awaiting_driver");
      expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledTimes(2);
      expect(await (await call("Bearer s3cret")).json()).toEqual({ checked: 0, expired: 0 });
      expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledTimes(2);
      expect((await pushKeys()).filter((k) => k.startsWith("ride_cancelled:c"))).toHaveLength(2);
    });
    it("libération en échec : la course est annulée, le règlement est réessayé au passage suivant (sans seconde notification)", async () => {
      vi.stubEnv("CRON_SECRET", "s3cret");
      const c = await mkClient("c");
      await waiting(c, "f1");
      stripeMock.paymentIntents.cancel.mockRejectedValueOnce(new Error("réseau"));
      await call("Bearer s3cret");
      expect((await bk("f1")).cancellation.paymentOutcome).toBe("failed");
      // Moins d'une minute après la tentative : pas de nouvelle tentative de règlement.
      expect(await (await call("Bearer s3cret")).json()).toEqual({ checked: 0, expired: 0 });
      expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledTimes(1);
      freezeClock(Date.now() + 61_000);
      expect(await (await call("Bearer s3cret")).json()).toEqual({ checked: 1, expired: 1 });
      expect((await bk("f1")).cancellation.paymentOutcome).toBe("released");
      expect((await pushKeys()).filter((k) => k.startsWith("ride_cancelled:f1"))).toHaveLength(1);
    });
  });
});

describe("annulation par le client : frais à confirmer", () => {
  async function assigned(c: TestClient, id: string, over: Record<string, unknown> = {}) {
    await seedDriver("drv1");
    await seedBooking(id, {
      userId: c.uid, driverId: "drv1", status: "assigned", driverAcceptedAt: ts(now() - 8 * MIN), rideKind: "immediate",
      reservationDate: ts(now() + 15 * MIN), createdAt: ts(now() - 12 * MIN), ...over,
    });
  }
  it("frais > 0 sans montant (absent, null) : 409 fee_confirmation_required avec le montant ; avec le bon montant : annulée", async () => {
    const c = await mkClient("c");
    await assigned(c, "a1");
    for (const body of [{}, { expectedFeeCents: null }]) {
      const r = await req(cancelRoute, c, { id: "a1", body });
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({ code: "fee_confirmation_required", newFeeCents: 1000 });
    }
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
    expect((await bk("a1")).status).toBe("assigned");
    expect((await req(cancelRoute, c, { id: "a1", body: { expectedFeeCents: 1000 } })).status).toBe(200);
  });
  it("frais 0 : accepté sans montant", async () => {
    const c = await mkClient("c");
    await assigned(c, "a2", { driverAcceptedAt: ts(now() - MIN) });
    expect((await req(cancelRoute, c, { id: "a2", body: {} })).status).toBe(200);
  });
});

describe("pages publiques de suivi : limite de débit par IP", () => {
  const vue = (token: string, ip?: string) =>
    vueRoute(new Request(`http://x/t/${token}/vue`, { headers: ip ? { "x-forwarded-for": ip } : {} }), { params: { token } });
  it("30 lectures par minute et par IP : la 31e reçoit 429 avec Retry-After ; une autre IP n'est pas touchée ; aucune IP -> pas de limite", async () => {
    const t = "a".repeat(43);
    freezeClock(Math.floor(Date.now() / MIN) * MIN + 1000);
    for (let i = 0; i < 30; i++) expect((await vue(t, "203.0.113.7")).status).toBe(404);
    const limited = await vue(t, "203.0.113.7");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await limited.json()).code).toBe("rate_limited");
    expect((await vue(t, "203.0.113.8")).status).toBe(404);
    for (let i = 0; i < 35; i++) expect((await vue(t)).status).toBe(404);
    // L'adresse n'est jamais stockée en clair.
    const docs = (await db().collection("clientRateLimits").get()).docs;
    expect(docs.length).toBeGreaterThan(0);
    expect(JSON.stringify(docs.map((d) => [d.id, d.data()]))).not.toContain("203.0.113");
  });
  it("lien vivant lu dans la limite : 200 ; au-delà, même un lien valide n'est plus lu", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    await seedBooking("pub", { userId: c.uid, driverId: "drv1", status: "assigned", driverAcceptedAt: Timestamp.now(), source: "client_app" });
    const token = (await (await req(shareRoute, c, { id: "pub", body: {} })).json()).token as string;
    freezeClock(Math.floor(Date.now() / MIN) * MIN + 1000);
    expect((await vue(token, "198.51.100.1")).status).toBe(200);
    for (let i = 0; i < 29; i++) await vue(token, "198.51.100.1");
    expect((await vue(token, "198.51.100.1")).status).toBe(429);
  });
});

describe("fiche chauffeur : téléphone seulement en E.164 valide", () => {
  it("numéro invalide ou ambigu : champ absent ; national français normalisé en +33", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    const ride = { userId: c.uid, driverId: "drv1", status: "assigned", driverAcceptedAt: ts(now() - MIN), driverEnRouteAt: ts(now()), rideKind: "immediate", reservationDate: ts(now() + 15 * MIN), createdAt: ts(now() - 2 * MIN), source: "client_app" };
    await seedBooking("p1", ride);
    const phoneOf = async () => (await (await get(detailRoute, c, "p1")).json()).driver;
    for (const phone of ["abc", "tel:+33698765432", "+33698765432;ext=1", "0698", "12345678", "", null, 5]) {
      await db().collection("drivers").doc("drv1").update({ phone });
      expect(await phoneOf(), String(phone)).not.toHaveProperty("phone");
    }
    await db().collection("drivers").doc("drv1").update({ phone: "06 98 76 54 32" });
    expect((await phoneOf()).phone).toBe("+33698765432");
    await db().collection("drivers").doc("drv1").update({ phone: "+33698765432" });
    expect((await phoneOf()).phone).toBe("+33698765432");
  });
});
