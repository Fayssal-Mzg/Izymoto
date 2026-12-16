// Lot M4a (SENSIBLE) : courses du client, annulation avec frais, partage, note, lieux enregistrés,
// client absent. Stripe simulé ; émulateurs Firestore/Auth demo-izymoto.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  customers: { create: vi.fn() },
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
import { POST as webhookRoute } from "@/app/api/webhooks/stripe/route";
import { computeCancellation } from "@/lib/client/cancel";
import { DEFAULT_PRICING_CONFIG, resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { publicShareView, hashToken } from "@/lib/client/share";
import { jsonRequest, resetEmulators } from "./helpers";
import { db, mkClient, PLACES, seedBooking, seedDriver, type TestClient } from "./client-helpers";

const MIN = 60_000;
const ts = (ms: number) => Timestamp.fromMillis(ms);
const now = () => Date.now();

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  vi.clearAllMocks();
  delete process.env.GOOGLE_REVIEW_URL;
  stripeMock.paymentIntents.cancel.mockResolvedValue({ status: "canceled" });
  stripeMock.paymentIntents.capture.mockResolvedValue({ status: "succeeded" });
});

const req = (route: any, c: TestClient | null, opts: { body?: unknown; method?: string; qs?: string; id?: string } = {}) =>
  route(jsonRequest(`/api/client/x${opts.qs ?? ""}`, { token: c?.token, body: opts.body, method: opts.method ?? "POST" }), opts.id ? { params: { id: opts.id } } : undefined);
const get = (route: any, c: TestClient | null, id?: string, qs = "") => req(route, c, { method: "GET", id, qs });
const json = async (r: Response) => r.json();

// Course attribuée à un chauffeur, appartenant au client.
async function assigned(c: TestClient, id = "card_pi_a", over: Record<string, unknown> = {}) {
  await seedDriver("drv1");
  await seedBooking(id, {
    userId: c.uid, driverId: "drv1", status: "assigned", driverAcceptedAt: ts(now() - MIN), rideKind: "immediate",
    reservationDate: ts(now() + 15 * MIN), createdAt: ts(now() - 2 * MIN), ...over,
  });
}

describe("liste et détail", () => {
  it("n'expose que les courses du compte, triées, paginées ; devis exclus", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await seedBooking("up1", { userId: a.uid, reservationDate: ts(now() + 5 * 3600_000) });
    await seedBooking("up2", { userId: a.uid, reservationDate: ts(now() + 2 * 3600_000) });
    await seedBooking("past1", { userId: a.uid, status: "completed", paymentStatus: "captured", reservationDate: ts(now() - 86400_000) });
    await seedBooking("can1", { userId: a.uid, status: "cancelled", reservationDate: ts(now() - 2 * 86400_000) });
    await seedBooking("dev1", { userId: a.uid, status: "devis" });
    await seedBooking("other", { userId: b.uid });
    const up = await json(await get(listRoute, a, undefined, "?scope=upcoming"));
    expect(up.rides.map((r: any) => r.id)).toEqual(["up2", "up1"]);
    expect(up.rides[0]).toMatchObject({ status: "searching", paymentState: "authorized", totalCents: 10000 });
    const past = await json(await get(listRoute, a, undefined, "?scope=past"));
    expect(past.rides.map((r: any) => r.id)).toEqual(["past1", "can1"]);
    expect(past.rides[0].paymentState).toBe("paid");
    const p1 = await json(await get(listRoute, a, undefined, "?scope=past&limit=1"));
    expect(p1.rides).toHaveLength(1);
    expect(p1.nextCursor).toBe("1");
    expect((await json(await get(listRoute, a, undefined, "?scope=past&limit=1&cursor=1"))).nextCursor).toBeNull();
    expect((await get(listRoute, a, undefined, "?scope=x")).status).toBe(400);
    expect((await get(listRoute, a, undefined, "?scope=past&limit=500")).status).toBe(400);
    expect((await get(listRoute, null)).status).toBe(401);
  });
  it("une course d'un autre compte, un devis ou une course inconnue : 404 identiques", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await seedBooking("mine", { userId: a.uid });
    await seedBooking("dev", { userId: a.uid, status: "devis" });
    const codes = [] as string[];
    for (const id of ["mine", "dev", "inconnue"]) {
      const r = await get(detailRoute, b, id);
      expect(r.status).toBe(404);
      codes.push((await r.json()).code);
    }
    expect(new Set(codes)).toEqual(new Set(["not_found"]));
    expect((await get(detailRoute, b, "../x")).status).toBe(404);
  });
  it("fiche chauffeur publique après acceptation : prénom, moto, plaque, téléphone ; jamais le nom de famille, l'IBAN, l'e-mail", async () => {
    const c = await mkClient("c");
    await assigned(c);
    await db().collection("drivers").doc("drv1").update({ email: "secret@x.fr", bank: { iban: "FR7600" }, lastName: "Bensalah" });
    const j = await json(await get(detailRoute, c, "card_pi_a"));
    expect(j.ride.status).toBe("accepted");
    expect(j.driver).toEqual({ firstName: "Karim", photoUrl: null, moto: { brand: "Honda", model: "Gold Wing", color: "Noir", plate: "AB-123-CD" }, phone: "+33698765432" });
    const text = JSON.stringify(j);
    for (const leak of ["Bensalah", "secret@x.fr", "FR7600", "drv1"]) expect(text).not.toContain(leak);
  });
  it("sans chauffeur : pas de fiche ; terminée : fiche sans téléphone ; annulée : pas de fiche", async () => {
    const c = await mkClient("c");
    await seedBooking("s", { userId: c.uid });
    expect((await json(await get(detailRoute, c, "s"))).driver).toBeNull();
    await assigned(c, "d", { status: "completed_by_driver" });
    const done = await json(await get(detailRoute, c, "d"));
    expect(done.driver.firstName).toBe("Karim");
    expect(done.driver.phone).toBeUndefined();
    expect(done.tracking).toBeNull();
    await assigned(c, "x", { status: "cancelled" });
    expect((await json(await get(detailRoute, c, "x"))).driver).toBeNull();
  });
  it("étapes : en route, arrivé", async () => {
    const c = await mkClient("c");
    await assigned(c, "e1", { driverEnRouteAt: ts(now()) });
    expect((await json(await get(detailRoute, c, "e1"))).ride.status).toBe("driver_en_route");
    await assigned(c, "e2", { driverEnRouteAt: ts(now()), driverArrivedAt: ts(now()) });
    expect((await json(await get(detailRoute, c, "e2"))).ride.status).toBe("driver_arrived");
  });
  it("position et heure d'arrivée : seulement pour sa course suivie, position du chauffeur assigné", async () => {
    const c = await mkClient("c");
    await assigned(c, "t1", { departCoords: { lat: 48.86, lng: 2.35 }, arriveeCoords: PLACES.orly, trackingOpensAt: ts(now() - MIN) });
    await db().collection("rideLocations").doc("t1").set({ driverId: "drv1", lat: 48.85, lng: 2.34, heading: 90, speed: 8, accuracy: 10, ts: Timestamp.now() });
    const j = await json(await get(detailRoute, c, "t1"));
    expect(j.tracking.position).toMatchObject({ lat: 48.85, lng: 2.34, heading: 90, stale: false });
    expect(j.tracking.eta).toMatchObject({ approximate: true, phase: "pickup" });
    expect(new Date(j.tracking.eta.arrivalAt).getTime()).toBeGreaterThan(now());
    // Position d'un autre chauffeur : ignorée.
    await db().collection("rideLocations").doc("t1").set({ driverId: "autre", lat: 1, lng: 1, ts: Timestamp.now() });
    expect((await json(await get(detailRoute, c, "t1"))).tracking.position).toBeNull();
    // Fenêtre de partage pas encore ouverte : aucun suivi.
    await assigned(c, "t2", { trackingOpensAt: ts(now() + 30 * MIN) });
    await db().collection("rideLocations").doc("t2").set({ driverId: "drv1", lat: 48.85, lng: 2.34, ts: Timestamp.now() });
    expect((await json(await get(detailRoute, c, "t2"))).tracking).toBeNull();
  });
});

describe("annulation : règles de frais (fonction pure, paramétrables)", () => {
  const cfg = DEFAULT_PRICING_CONFIG;
  const b = (over: Record<string, unknown>) => ({ status: "assigned", driverId: "d", prix: 100, rideKind: "immediate", driverAcceptedAt: ts(1_000_000), createdAt: ts(0), reservationDate: ts(3_600_000 * 5), ...over });
  it("sans chauffeur : gratuit", () => {
    expect(computeCancellation(b({ status: "awaiting_driver", driverId: undefined }), cfg, 5_000_000)).toMatchObject({ cancellable: true, feeCents: 0, rule: "no_driver" });
  });
  it("immédiate : gratuite 5 min après l'acceptation, puis 10 €", () => {
    expect(computeCancellation(b({}), cfg, 1_000_000 + 5 * MIN)).toMatchObject({ feeCents: 0, rule: "immediate_free" });
    expect(computeCancellation(b({}), cfg, 1_000_000 + 5 * MIN + 1)).toMatchObject({ feeCents: 1000, rule: "immediate_after_grace" });
  });
  it("immédiate : frais plafonnés au prix", () => {
    expect(computeCancellation(b({ prix: 6 }), cfg, 1_000_000 + 10 * MIN).feeCents).toBe(600);
  });
  it("programmée : gratuite jusqu'à 1 h avant, puis 50 %", () => {
    const dep = 10 * 3_600_000;
    const sched = b({ rideKind: "scheduled", reservationDate: ts(dep) });
    expect(computeCancellation(sched, cfg, dep - 3_600_000)).toMatchObject({ feeCents: 0, rule: "scheduled_free" });
    expect(computeCancellation(sched, cfg, dep - 3_600_000 + 1)).toMatchObject({ feeCents: 5000, rule: "scheduled_fee" });
  });
  it("paramètres changés : appliqués", () => {
    const c2 = { ...cfg, cancellation: { ...cfg.cancellation, immediateFeeCents: 2500, immediateFreeMinutes: 0 } };
    expect(computeCancellation(b({}), c2, 1_000_000 + MIN).feeCents).toBe(2500);
  });
  it("démarrée, terminée, annulée : refusé", () => {
    expect(computeCancellation(b({ status: "in_progress" }), cfg, 0)).toMatchObject({ cancellable: false, code: "ride_started" });
    expect(computeCancellation(b({ status: "completed" }), cfg, 0)).toMatchObject({ cancellable: false, code: "already_completed" });
    expect(computeCancellation(b({ status: "cancelled" }), cfg, 0)).toMatchObject({ cancellable: false, code: "already_cancelled" });
  });
});

describe("annulation par le client", () => {
  it("aperçu sans écriture", async () => {
    const c = await mkClient("c");
    await assigned(c);
    const j = await json(await get(previewRoute, c, "card_pi_a"));
    expect(j).toMatchObject({ cancellable: true, feeCents: 0, rule: "immediate_free", totalCents: 10000 });
    const viaDry = await json(await req(cancelRoute, c, { id: "card_pi_a", body: { dryRun: true } }));
    expect(viaDry.rule).toBe("immediate_free");
    expect((await db().collection("bookings").doc("card_pi_a").get()).data()!.status).toBe("assigned");
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
  });
  it("gratuite : course annulée, empreinte libérée, chauffeur prévenu, historique mis à jour, pool vide", async () => {
    const c = await mkClient("c");
    await assigned(c);
    const res = await req(cancelRoute, c, { id: "card_pi_a", body: {} });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "cancelled", feeCents: 0, paymentOutcome: "released" });
    expect(stripeMock.paymentIntents.cancel).toHaveBeenCalledWith("pi_seed", { cancellation_reason: "requested_by_customer" }, expect.any(Object));
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
    const b = (await db().collection("bookings").doc("card_pi_a").get()).data()!;
    expect(b).toMatchObject({ status: "cancelled", cancelledBy: "client", paymentStatus: "released" });
    expect((await db().collection("driverRides").doc("drv1").collection("rides").doc("card_pi_a").get()).data()!.status).toBe("cancelled");
    expect((await db().collection("pushEvents").doc("ride_cancelled:card_pi_a:drv1").get()).exists).toBe(true);
    expect((await db().collection("ridePool").doc("card_pi_a").get()).exists).toBe(false);
  });
  it("frais d'annulation : capture partielle, part chauffeur 80 % dans driverRides", async () => {
    const c = await mkClient("c");
    await assigned(c, "card_pi_a", { driverAcceptedAt: ts(now() - 8 * MIN) });
    const res = await req(cancelRoute, c, { id: "card_pi_a", body: { expectedFeeCents: 1000 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ feeCents: 1000, rule: "immediate_after_grace", paymentOutcome: "captured" });
    expect(stripeMock.paymentIntents.capture).toHaveBeenCalledWith("pi_seed", { amount_to_capture: 1000 }, expect.any(Object));
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
    const b = (await db().collection("bookings").doc("card_pi_a").get()).data()!;
    expect(b).toMatchObject({ status: "cancelled", paymentStatus: "captured", amountCaptured: 10, driverShareCents: 800, platformShareCents: 200 });
    const h = (await db().collection("driverRides").doc("drv1").collection("rides").doc("card_pi_a").get()).data()!;
    expect(h).toMatchObject({ status: "cancelled", driverShareCents: 800, cancellationFeeCents: 1000 });
  });
  it("frais affichés périmés : 409 fee_changed, rien d'annulé", async () => {
    const c = await mkClient("c");
    await assigned(c, "card_pi_a", { driverAcceptedAt: ts(now() - 8 * MIN) });
    const res = await req(cancelRoute, c, { id: "card_pi_a", body: { expectedFeeCents: 0 } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "fee_changed", newFeeCents: 1000 });
    expect((await db().collection("bookings").doc("card_pi_a").get()).data()!.status).toBe("assigned");
  });
  it("idempotent : second appel = même résultat, un seul encaissement", async () => {
    const c = await mkClient("c");
    await assigned(c, "card_pi_a", { driverAcceptedAt: ts(now() - 8 * MIN) });
    const a = await json(await req(cancelRoute, c, { id: "card_pi_a", body: { expectedFeeCents: 1000 } }));
    const b = await json(await req(cancelRoute, c, { id: "card_pi_a", body: {} }));
    expect(b).toEqual(a);
    expect(stripeMock.paymentIntents.capture).toHaveBeenCalledTimes(1);
  });
  it("paiement en échec : course annulée, 502, puis nouvel appel retente et aboutit", async () => {
    const c = await mkClient("c");
    await assigned(c);
    stripeMock.paymentIntents.cancel.mockRejectedValueOnce(new Error("réseau"));
    const r1 = await req(cancelRoute, c, { id: "card_pi_a", body: {} });
    expect(r1.status).toBe(502);
    expect((await r1.json()).code).toBe("payment_provider_failed");
    expect((await db().collection("bookings").doc("card_pi_a").get()).data()!.status).toBe("cancelled");
    const r2 = await req(cancelRoute, c, { id: "card_pi_a", body: {} });
    expect(r2.status).toBe(200);
    expect((await r2.json()).paymentOutcome).toBe("released");
  });
  it("en attente de chauffeur : gratuit, sortie du pool", async () => {
    const c = await mkClient("c");
    await seedBooking("w", { userId: c.uid });
    await db().collection("ridePool").doc("w").set({ bookingId: "w" });
    const res = await req(cancelRoute, c, { id: "w", body: {} });
    expect(await res.json()).toMatchObject({ feeCents: 0, rule: "no_driver", paymentOutcome: "released" });
    expect((await db().collection("ridePool").doc("w").get()).exists).toBe(false);
  });
  it("course démarrée ou terminée : 409 not_cancellable", async () => {
    const c = await mkClient("c");
    await assigned(c, "s1", { status: "in_progress" });
    await assigned(c, "s2", { status: "completed" });
    for (const id of ["s1", "s2"]) {
      const r = await req(cancelRoute, c, { id, body: {} });
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe("not_cancellable");
    }
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
  });
  it("course d'un autre compte : 404, aucun effet Stripe", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await assigned(a);
    expect((await req(cancelRoute, b, { id: "card_pi_a", body: {} })).status).toBe(404);
    expect((await get(previewRoute, b, "card_pi_a")).status).toBe(404);
    expect(stripeMock.paymentIntents.cancel).not.toHaveBeenCalled();
    expect((await db().collection("bookings").doc("card_pi_a").get()).data()!.status).toBe("assigned");
  });
  it("carte enregistrée sans empreinte (départ lointain) : frais notés à encaisser, rien chez Stripe", async () => {
    const c = await mkClient("c");
    await assigned(c, "deferred_seti_a", { paymentStatus: "card_saved", setupIntentId: "seti_a", rideKind: "scheduled", reservationDate: ts(now() + 30 * MIN), driverAcceptedAt: ts(now() - 3600_000) });
    const r = await json(await req(cancelRoute, c, { id: "deferred_seti_a", body: { expectedFeeCents: 5000 } }));
    expect(r).toMatchObject({ feeCents: 5000, rule: "scheduled_fee", paymentOutcome: "fee_uncollected" });
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
  });
  it("course payée au portefeuille : remboursement du prix moins les frais, une seule fois", async () => {
    const c = await mkClient("c");
    await db().collection("wallets").doc(c.uid).set({ userId: c.uid, balanceCents: 0, currency: "EUR" });
    await assigned(c, "w1", { paymentStatus: "paid_wallet", paymentMethod: "wallet", paymentId: null, driverAcceptedAt: ts(now() - 8 * MIN) });
    const r = await json(await req(cancelRoute, c, { id: "w1", body: { expectedFeeCents: 1000 } }));
    expect(r.paymentOutcome).toBe("refunded_wallet");
    expect((await db().collection("wallets").doc(c.uid).get()).data()!.balanceCents).toBe(9000);
    await json(await req(cancelRoute, c, { id: "w1", body: {} }));
    expect((await db().collection("wallets").doc(c.uid).get()).data()!.balanceCents).toBe(9000);
  });
  it("paiement mixte ou déjà encaissé : 409 contact_support, rien modifié", async () => {
    const c = await mkClient("c");
    await assigned(c, "h1", { paymentMethod: "hybrid" });
    await assigned(c, "h2", { paymentStatus: "captured" });
    for (const id of ["h1", "h2"]) {
      const r = await req(cancelRoute, c, { id, body: {} });
      expect(r.status).toBe(409);
      expect((await r.json()).code).toBe("contact_support");
      expect((await db().collection("bookings").doc(id).get()).data()!.status).toBe("assigned");
    }
  });
});

describe("webhook Stripe et course annulée avec frais", () => {
  it("la capture partielle ne remet pas la course en « completed » et n'envoie pas d'avis", async () => {
    const c = await mkClient("c");
    await assigned(c, "card_pi_a", { status: "cancelled", cancellation: { by: "client", feeCents: 1000, paymentOutcome: "captured" }, paymentStatus: "authorized", email: "x@y.fr" });
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    stripeMock.webhooks.constructEvent.mockReturnValue({ id: "evt_1", type: "payment_intent.succeeded", data: { object: { id: "pi_seed", amount_received: 1000, metadata: {} } } });
    const r = await webhookRoute(new Request("http://localhost/api/webhooks/stripe", { method: "POST", headers: { "stripe-signature": "s" }, body: "{}" }));
    expect(r.status).toBe(200);
    const b = (await db().collection("bookings").doc("card_pi_a").get()).data()!;
    expect(b.status).toBe("cancelled");
    expect(b.paymentStatus).toBe("captured");
    expect(b.amountCaptured).toBe(10);
    expect(b.reviewRequestEmailSentAt).toBeUndefined();
  });
});

describe("client absent (chauffeur)", () => {
  const noShow = (token: string | undefined, bookingId: unknown) => noShowRoute(jsonRequest("/api/rides/no-show", { token, body: { bookingId } }));
  async function setup(arrivedMinAgo: number | null) {
    const c = await mkClient("c");
    const d = await mkClient("drv");
    await seedDriver(d.uid);
    await seedBooking("ns1", {
      userId: c.uid, driverId: d.uid, status: "assigned", prix: 100, driverAcceptedAt: ts(now() - 30 * MIN), reservationDate: ts(now() - 40 * MIN),
      departCoords: { lat: 48.8556, lng: 2.3606 }, ...(arrivedMinAgo !== null ? { driverArrivedAt: ts(now() - arrivedMinAgo * MIN) } : {}),
    });
    await db().collection("rideLocations").doc("ns1").set({ driverId: d.uid, lat: 48.8557, lng: 2.3607, ts: Timestamp.now() });
    return { c, d };
  }
  it("après 10 min sur place : 50 % du prix (10 € au moins), part chauffeur 80 %, client prévenu", async () => {
    const { d } = await setup(11);
    const res = await noShow(d.token, "ns1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ feeCents: 5000, rule: "no_show", paymentOutcome: "captured" });
    expect(stripeMock.paymentIntents.capture).toHaveBeenCalledWith("pi_seed", { amount_to_capture: 5000 }, expect.any(Object));
    const b = (await db().collection("bookings").doc("ns1").get()).data()!;
    expect(b).toMatchObject({ status: "cancelled", cancelledBy: "driver_no_show", driverShareCents: 4000 });
    expect((await db().collection("driverRides").doc(d.uid).collection("rides").doc("ns1").get()).data()!.cancellationFeeCents).toBe(5000);
    const events = (await db().collection("pushEvents").get()).docs.map((x) => x.id);
    expect(events.some((id) => id.startsWith("ride_cancelled:ns1:0"))).toBe(true);
  });
  it("trop tôt (moins de 10 min) : 409 no_show_too_early ; pas arrivé : 409 ; autre chauffeur : 404 ; sans jeton : 401", async () => {
    const { d } = await setup(5);
    const r = await noShow(d.token, "ns1");
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("no_show_too_early");
    const other = await mkClient("other");
    expect((await noShow(other.token, "ns1")).status).toBe(404);
    expect((await noShow(undefined, "ns1")).status).toBe(401);
    expect(stripeMock.paymentIntents.capture).not.toHaveBeenCalled();
  });
  it("chauffeur pas encore arrivé : 409 not_arrived", async () => {
    const { d } = await setup(null);
    const r = await noShow(d.token, "ns1");
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("not_arrived");
  });
  it("le client ne peut pas se déclarer absent lui-même", async () => {
    const { c } = await setup(20);
    expect((await noShow(c.token, "ns1")).status).toBe(404);
  });
});

describe("partage du trajet", () => {
  it("crée un lien à jeton ; la page ne montre ni nom ni téléphone ni adresse ; morte en fin de course", async () => {
    const c = await mkClient("c");
    await assigned(c, "card_pi_a", { phone: "+33600000000", name: "Secret Client", driverEnRouteAt: ts(now()) });
    const res = await req(shareRoute, c, { id: "card_pi_a", body: {} });
    expect(res.status).toBe(200);
    const { url, token } = await res.json();
    expect(url).toBe(`https://izymoto.com/t/${token}`);
    expect(token).toHaveLength(43);
    // Seule l'empreinte du jeton est stockée.
    expect((await db().collection("rideShares").doc(token).get()).exists).toBe(false);
    expect((await db().collection("rideShares").doc(hashToken(token)).get()).exists).toBe(true);
    const v = await publicShareView(token);
    expect(v).toMatchObject({ status: "driver_en_route", driverFirstName: "Karim", moto: { plate: "AB-123-CD", model: "Gold Wing" } });
    const text = JSON.stringify(v);
    for (const leak of ["Secret Client", "+33600000000", "Rivoli", "Orly", "Bensalah", c.uid]) expect(text).not.toContain(leak);
    await db().collection("bookings").doc("card_pi_a").update({ status: "completed_by_driver" });
    expect(await publicShareView(token)).toBeNull();
  });
  it("jeton inconnu, malformé ou révoqué : rien ; un nouveau lien remplace l'ancien", async () => {
    const c = await mkClient("c");
    await assigned(c);
    expect(await publicShareView("x")).toBeNull();
    expect(await publicShareView("a".repeat(43))).toBeNull();
    const t1 = (await json(await req(shareRoute, c, { id: "card_pi_a", body: {} }))).token;
    const t2 = (await json(await req(shareRoute, c, { id: "card_pi_a", body: {} }))).token;
    expect(await publicShareView(t1)).toBeNull();
    expect(await publicShareView(t2)).not.toBeNull();
    expect((await json(await get(detailRoute, c, "card_pi_a"))).shareActive).toBe(true);
    expect((await req(unshareRoute, c, { id: "card_pi_a", method: "DELETE" })).status).toBe(200);
    expect(await publicShareView(t2)).toBeNull();
  });
  it("course d'un autre compte ou terminée : refus", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await assigned(a, "r1");
    expect((await req(shareRoute, b, { id: "r1", body: {} })).status).toBe(404);
    expect((await req(unshareRoute, b, { id: "r1", method: "DELETE" })).status).toBe(404);
    await assigned(a, "r2", { status: "completed" });
    const r = await req(shareRoute, a, { id: "r2", body: {} });
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("not_shareable");
  });
});

describe("note de la course", () => {
  it("1 à 5, une seule fois ; 5 étoiles -> avis Google ; moyenne des N dernières, sans auteur côté chauffeur", async () => {
    const c = await mkClient("c");
    process.env.GOOGLE_REVIEW_URL = "https://g.page/r/Cdn8LqQQF9TKEBM/review";
    await db().collection("settings").doc("pricing").set({ ratings: { windowSize: 5 } });
    await seedDriver("drv1");
    for (const id of ["r1", "r2", "r3", "r4", "r5", "r6"]) await seedBooking(id, { userId: c.uid, driverId: "drv1", status: "completed", paymentStatus: "captured" });
    const rate = (id: string, body: unknown) => req(ratingRoute, c, { id, body });
    const r1 = await json(await rate("r1", { stars: 5, comment: "Super" }));
    expect(r1).toEqual({ rated: true, stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/r/Cdn8LqQQF9TKEBM/review" });
    const dup = await rate("r1", { stars: 1 });
    expect(dup.status).toBe(409);
    expect((await dup.json()).code).toBe("already_rated");
    expect((await json(await rate("r2", { stars: 4 }))).suggestGoogleReview).toBe(false);
    await rate("r3", { stars: 2 });
    await rate("r4", { stars: 1 });
    // Moins de 5 notes : aucune moyenne publiée au chauffeur.
    expect((await db().collection("drivers").doc("drv1").get()).data()!.rating).toBeUndefined();
    await rate("r5", { stars: 3 });
    await rate("r6", { stars: 4 });
    const d = (await db().collection("drivers").doc("drv1").get()).data()!;
    // Publication toutes les 5 notes : la 5e a publié (moyenne à 0,1 près, nombre arrondi à la dizaine inférieure), la 6e non.
    expect(d.rating).toMatchObject({ count: 0, windowSize: 5, average: 3 });
    // Notes individuelles : uniquement dans la collection serveur, jamais sur la fiche du chauffeur.
    expect(d.rating.recent).toBeUndefined();
    expect((await db().collection("driverRatingStats").doc("drv1").get()).data()!.recent).toEqual([4, 2, 1, 3, 4]);
    expect(JSON.stringify(d.rating)).not.toContain(c.uid);
    expect((await db().collection("ratings").doc("r1").get()).data()).toMatchObject({ userId: c.uid, driverId: "drv1", stars: 5, comment: "Super" });
    expect((await json(await get(detailRoute, c, "r1"))).ride.rating).toEqual({ stars: 5 });
  });
  it("entrées invalides, course non terminée, course d'un autre : refus", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await seedDriver("drv1");
    await seedBooking("k1", { userId: a.uid, driverId: "drv1", status: "completed", paymentStatus: "captured" });
    await seedBooking("k2", { userId: a.uid, driverId: "drv1", status: "assigned" });
    const rate = (c: TestClient, id: string, body: unknown) => req(ratingRoute, c, { id, body });
    for (const stars of [0, 6, 3.5, "5", null, undefined]) expect((await rate(a, "k1", { stars })).status, String(stars)).toBe(400);
    expect((await rate(a, "k1", { stars: 3, comment: "x".repeat(501) })).status).toBe(400);
    expect((await rate(a, "k2", { stars: 3 })).status).toBe(409);
    expect((await rate(b, "k1", { stars: 3 })).status).toBe(404);
    expect((await db().collection("ratings").get()).size).toBe(0);
  });
});

describe("lieux enregistrés", () => {
  const place = (over: object = {}) => ({ kind: "home", label: "Domicile", address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606, ...over });
  it("création, liste, modification, suppression ; un seul domicile ; isolation entre comptes", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await req(placesPost, a, { body: place() });
    const p2 = (await json(await req(placesPost, a, { body: place({ label: "Nouveau domicile", address: "1 Rue X, 75002 Paris" }) }))).place;
    expect((await json(await get(placesGet, a))).places.map((p: any) => p.id)).toEqual([p2.id]);
    await req(placesPost, a, { body: place({ kind: "work", label: "Travail" }) });
    const o = (await json(await req(placesPost, a, { body: place({ kind: "other", label: "Maman" }) }))).place;
    expect((await json(await get(placesGet, a))).places).toHaveLength(3);
    expect((await json(await get(placesGet, b))).places).toEqual([]);
    expect((await req(placePut, b, { id: o.id, method: "PUT", body: place({ kind: "other", label: "Pirate" }) })).status).toBe(404);
    expect((await req(placeDelete, b, { id: o.id, method: "DELETE" })).status).toBe(404);
    const up = await json(await req(placePut, a, { id: o.id, method: "PUT", body: place({ kind: "other", label: "Mamie" }) }));
    expect(up.place.label).toBe("Mamie");
    expect((await json(await req(placeDelete, a, { id: o.id, method: "DELETE" }))).deleted).toBe(true);
    expect((await json(await get(placesGet, a))).places).toHaveLength(2);
  });
  it("entrées invalides -> 400 ; plafond -> 409 limit_reached", async () => {
    const a = await mkClient("a");
    for (const body of [place({ kind: "x" }), place({ label: "" }), place({ label: "x".repeat(41) }), place({ address: "" }), place({ lat: 200 }), place({ lng: "a" })]) {
      expect((await req(placesPost, a, { body })).status, JSON.stringify(body)).toBe(400);
    }
    for (let i = 0; i < 20; i++) expect((await req(placesPost, a, { body: place({ kind: "other", label: `L${i}` }) })).status).toBe(200);
    const r = await req(placesPost, a, { body: place({ kind: "other", label: "de trop" }) });
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("limit_reached");
  });
  it("sans jeton -> 401", async () => {
    expect((await get(placesGet, null)).status).toBe(401);
  });
});
