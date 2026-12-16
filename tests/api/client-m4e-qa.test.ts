// Lot M4e — QA hostile côté serveur : annulation sans frais affichés, frais et empreinte, fiche chauffeur et position
// (fenêtre de suivi), vue publique /t/{jeton}/vue (404 identiques, en-têtes, force brute), statuts inconnus,
// contenu des notifications, fichiers d'association .well-known. Stripe simulé ; émulateurs demo-izymoto.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  customers: { create: vi.fn(), del: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), capture: vi.fn() },
  webhooks: { constructEvent: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn() }; } }));

import { GET as detailRoute } from "@/app/api/client/rides/[id]/route";
import { GET as previewRoute, POST as cancelRoute } from "@/app/api/client/rides/[id]/cancel/route";
import { POST as shareRoute, DELETE as unshareRoute } from "@/app/api/client/rides/[id]/share/route";
import { GET as vueRoute } from "@/app/t/[token]/vue/route";
import { GET as aasa } from "@/app/.well-known/apple-app-site-association/route";
import { GET as assetlinks } from "@/app/.well-known/assetlinks.json/route";
import { clientMessage, type ClientEventType } from "@/lib/push/events";
import { clientStatusOf } from "@/lib/client/rides";
import { resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { jsonRequest, resetEmulators } from "./helpers";
import { db, mkClient, seedBooking, seedDriver, type TestClient } from "./client-helpers";
import { freezeClock, unfreezeClock } from "./client-hostile-helpers";

const MIN = 60_000;
const ts = (ms: number) => Timestamp.fromMillis(ms);
const now = () => Date.now();
const KNOWN = ["searching", "accepted", "driver_en_route", "driver_arrived", "in_progress", "completed", "cancelled"];

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  vi.clearAllMocks();
  stripeMock.paymentIntents.cancel.mockResolvedValue({ status: "canceled" });
  stripeMock.paymentIntents.capture.mockResolvedValue({ status: "succeeded" });
});
afterEach(() => {
  unfreezeClock();
  vi.unstubAllEnvs();
});

const req = (route: any, c: TestClient | null, opts: { body?: unknown; method?: string; id?: string } = {}) =>
  route(jsonRequest("/api/client/x", { token: c?.token, body: opts.body, method: opts.method ?? "POST" }), opts.id !== undefined ? { params: { id: opts.id } } : undefined);
const get = (route: any, c: TestClient | null, id?: string) => req(route, c, { method: "GET", id });
const bk = async (id: string) => (await db().collection("bookings").doc(id).get()).data()!;
const captures = () => stripeMock.paymentIntents.capture.mock.calls;

async function assigned(c: TestClient, id: string, over: Record<string, unknown> = {}) {
  await seedDriver("drv1");
  await seedBooking(id, {
    userId: c.uid, driverId: "drv1", status: "assigned", driverAcceptedAt: ts(now() - 8 * MIN), rideKind: "immediate",
    reservationDate: ts(now() + 15 * MIN), createdAt: ts(now() - 12 * MIN), ...over,
  });
}

// ============================================================================ Annulation : frais affichés

describe("annulation : frais affichés (expectedFeeCents) et empreinte", () => {
  it("annulation SANS expectedFeeCents alors que des frais s'appliquent (10 €) -> refusée 409 fee_confirmation_required, la course n'est ni annulée ni facturée", async () => {
    const c = await mkClient("c");
    await assigned(c, "nofee");
    const preview = await (await get(previewRoute, c, "nofee")).json();
    expect(preview.feeCents).toBe(1000);
    const r = await req(cancelRoute, c, { id: "nofee", body: {} });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: "fee_confirmation_required", newFeeCents: 1000 });
    expect((await bk("nofee")).status).toBe("assigned");
    expect(captures()).toHaveLength(0);
  });
  it("expectedFeeCents: null avec frais -> refusé de la même façon", async () => {
    const c = await mkClient("c");
    await assigned(c, "nullfee");
    const r = await req(cancelRoute, c, { id: "nullfee", body: { expectedFeeCents: null } });
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("fee_confirmation_required");
    expect((await bk("nullfee")).status).toBe("assigned");
  });
  it("sans frais (gratuit), l'annulation sans montant reste acceptée (course sans chauffeur, ou dans le délai gratuit)", async () => {
    const c = await mkClient("c");
    await assigned(c, "free", { driverAcceptedAt: ts(now() - MIN) });
    expect((await req(cancelRoute, c, { id: "free", body: {} })).status).toBe(200);
    await seedBooking("nodrv", { userId: c.uid, status: "awaiting_driver", driverId: null });
    expect((await req(cancelRoute, c, { id: "nodrv", body: {} })).status).toBe(200);
    expect(captures()).toHaveLength(0);
  });
  it("frais affichés périmés (le délai gratuit vient de se terminer) : 409 fee_changed avec le montant du serveur, rien annulé ni facturé", async () => {
    const c = await mkClient("c");
    const clock = freezeClock();
    const T = clock.now();
    await assigned(c, "late", { driverAcceptedAt: ts(T - 5 * MIN) });
    expect((await (await get(previewRoute, c, "late")).json()).feeCents).toBe(0);
    clock.set(T + 1);
    const r = await req(cancelRoute, c, { id: "late", body: { expectedFeeCents: 0 } });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ code: "fee_changed", newFeeCents: 1000 });
    expect((await bk("late")).status).toBe("assigned");
    expect(captures()).toHaveLength(0);
  });
  it("frais jamais supérieurs à l'empreinte : aperçu, refus fee_changed, puis annulation avec le montant plafonné ; capture = frais", async () => {
    const c = await mkClient("c");
    await assigned(c, "cap", { prix: 100, amountAuthorized: 3, paymentId: "pi_cap" });
    const preview = await (await get(previewRoute, c, "cap")).json();
    expect(preview.feeCents).toBe(300);
    expect(preview.totalCents).toBe(10000);
    const tooHigh = await req(cancelRoute, c, { id: "cap", body: { expectedFeeCents: 1000 } });
    expect(tooHigh.status).toBe(409);
    expect(await tooHigh.json()).toMatchObject({ code: "fee_changed", newFeeCents: 300 });
    expect((await req(cancelRoute, c, { id: "cap", body: { expectedFeeCents: 300 } })).status).toBe(200);
    expect(captures()).toHaveLength(1);
    expect(captures()[0][1].amount_to_capture).toBe(300);
    const stored = (await bk("cap")).cancellation;
    expect(stored.feeCents).toBeLessThanOrEqual(300);
  });
  it("programmée (50 %) et empreinte à zéro / négative / non numérique : frais bornés, jamais négatifs, jamais > prix ; aucune erreur serveur", async () => {
    const c = await mkClient("c");
    const sched = { rideKind: "scheduled", createdAt: ts(now() - 5 * 3600_000), reservationDate: ts(now() + 20 * MIN) };
    const cases: Array<[unknown, number]> = [[0, 0], [-5, 0], [20, 2000], ["x", 5000], [null, 5000]];
    for (const [i, [authorized, fee]] of cases.entries()) {
      await assigned(c, `z${i}`, { ...sched, prix: 100, amountAuthorized: authorized, paymentId: `pi_z${i}` });
      const r = await get(previewRoute, c, `z${i}`);
      expect(r.status, String(authorized)).toBe(200);
      const j = await r.json();
      expect(j.feeCents, String(authorized)).toBe(fee);
      expect(j.feeCents).toBeGreaterThanOrEqual(0);
      expect(j.feeCents).toBeLessThanOrEqual(j.totalCents);
    }
  });
  it("double appui : deux annulations simultanées avec les mêmes frais -> un seul effet, mêmes réponses, même clé d'idempotence Stripe", async () => {
    const c = await mkClient("c");
    await assigned(c, "dbl", { paymentId: "pi_dbl" });
    const [a, b] = await Promise.all([req(cancelRoute, c, { id: "dbl", body: { expectedFeeCents: 1000 } }), req(cancelRoute, c, { id: "dbl", body: { expectedFeeCents: 1000 } })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await a.json()).toEqual(await b.json());
    // Stripe peut recevoir deux appels, mais avec la MÊME clé d'idempotence et le même montant (donc un seul débit réel).
    const calls = captures();
    expect(new Set(calls.map((x: any[]) => x[2]?.idempotencyKey)).size).toBe(1);
    expect(calls[0][2]?.idempotencyKey).toBeTruthy();
    expect(new Set(calls.map((x: any[]) => x[1].amount_to_capture))).toEqual(new Set([1000]));
  });
  it("course démarrée : not_cancellable (aperçu et annulation), rien facturé ; course d'un autre compte : 404 identique à une course inconnue", async () => {
    const c = await mkClient("c");
    const other = await mkClient("o");
    await assigned(c, "started", { status: "in_progress" });
    const p = await get(previewRoute, c, "started");
    expect((await p.json()).cancellable).toBe(false);
    const r = await req(cancelRoute, c, { id: "started", body: { expectedFeeCents: 0 } });
    expect(r.status).toBe(409);
    expect((await r.json()).code).toBe("not_cancellable");
    const foreign = await req(cancelRoute, other, { id: "started", body: { expectedFeeCents: 0 } });
    const unknown = await req(cancelRoute, other, { id: "inconnue", body: { expectedFeeCents: 0 } });
    expect(foreign.status).toBe(404);
    expect({ status: foreign.status, body: await foreign.json() }).toEqual({ status: unknown.status, body: await unknown.json() });
    expect(captures()).toHaveLength(0);
  });
  it("paiement déjà encaissé : contact_support, rien annulé ni modifié", async () => {
    const c = await mkClient("c");
    await assigned(c, "cap2", { paymentStatus: "captured" });
    const r = await req(cancelRoute, c, { id: "cap2", body: { expectedFeeCents: 1000 } });
    expect([409, 502]).toContain(r.status);
    expect(["contact_support", "not_cancellable"]).toContain((await r.json()).code);
    expect((await bk("cap2")).status).toBe("assigned");
  });
});

// ============================================================================ Fiche chauffeur et position : fenêtre

describe("fiche chauffeur et position : fenêtre de suivi", () => {
  const detail = async (c: TestClient, id: string) => (await get(detailRoute, c, id)).json();

  it("acceptée, fenêtre de suivi PAS ouverte : ni numéro de téléphone ni position (même avec un document de position valide)", async () => {
    const c = await mkClient("c");
    await assigned(c, "closed", { driverEnRouteAt: null, trackingOpensAt: ts(now() + 10 * MIN) });
    await db().collection("rideLocations").doc("closed").set({ driverId: "drv1", lat: 48.8123, lng: 2.3123, ts: Timestamp.now() });
    const j = await detail(c, "closed");
    expect(j.status ?? j.ride.status).toBe("accepted");
    expect(j.driver.phone).toBeUndefined();
    expect(j.tracking).toBeNull();
    expect(JSON.stringify(j)).not.toContain("+33698765432");
    expect(JSON.stringify(j)).not.toContain("48.8123");
  });
  it("fenêtre ouverte : position du chauffeur assigné seulement ; document d'un autre chauffeur, coordonnées non numériques ou absentes : aucune position", async () => {
    const c = await mkClient("c");
    await assigned(c, "open", { trackingOpensAt: ts(now() - MIN) });
    const loc = db().collection("rideLocations").doc("open");
    await loc.set({ driverId: "drv1", lat: 48.8123, lng: 2.3123, ts: Timestamp.now() });
    expect((await detail(c, "open")).tracking.position).toMatchObject({ lat: 48.8123, lng: 2.3123, stale: false });
    for (const bad of [{ driverId: "drv2", lat: 48.8, lng: 2.3 }, { driverId: "drv1", lat: "48.8", lng: "2.3" }, { driverId: "drv1" }, { driverId: null, lat: 48.8, lng: 2.3 }, {}]) {
      await loc.set({ ...bad, ts: Timestamp.now() });
      const j = await detail(c, "open");
      expect(j.tracking.position, JSON.stringify(bad)).toBeNull();
      expect(j.tracking.eta, JSON.stringify(bad)).toBeNull();
    }
  });
  it("position ancienne : marquée « périmée » (stale), jamais présentée comme récente", async () => {
    const c = await mkClient("c");
    await assigned(c, "old", { trackingOpensAt: ts(now() - MIN) });
    await db().collection("rideLocations").doc("old").set({ driverId: "drv1", lat: 48.81, lng: 2.31, ts: ts(now() - 30 * MIN) });
    expect((await detail(c, "old")).tracking.position.stale).toBe(true);
  });
  it("course d'un autre compte : aucune fiche, aucune position, 404 identique", async () => {
    const owner = await mkClient("o");
    const other = await mkClient("x");
    await assigned(owner, "mine", { trackingOpensAt: ts(now() - MIN) });
    await db().collection("rideLocations").doc("mine").set({ driverId: "drv1", lat: 48.8123, lng: 2.3123, ts: Timestamp.now() });
    const r = await get(detailRoute, other, "mine");
    const u = await get(detailRoute, other, "n-existe-pas");
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual(await u.json());
  });
  it("photo : http, javascript, data, vide ou non texte -> absente ; https conservée ; note absente sous 10 notes (valeurs hostiles)", async () => {
    const c = await mkClient("c");
    await assigned(c, "photo", { trackingOpensAt: ts(now() - MIN) });
    for (const photoUrl of ["http://cdn.test/a.jpg", "javascript:alert(1)", "data:image/png;base64,AAAA", "", 5, null, { url: "https://x" }]) {
      await db().collection("drivers").doc("drv1").update({ photoUrl, rating: { average: 5, count: 9 } });
      const j = await detail(c, "photo");
      expect(j.driver.photoUrl, JSON.stringify(photoUrl)).toBeNull();
      expect(j.driver).not.toHaveProperty("rating");
    }
    await db().collection("drivers").doc("drv1").update({ photoUrl: "https://cdn.test/a.jpg" });
    expect((await detail(c, "photo")).driver.photoUrl).toBe("https://cdn.test/a.jpg");
  });
  it("course terminée ou annulée : ni numéro, ni position ; même si le chauffeur a un numéro et un document de position", async () => {
    const c = await mkClient("c");
    for (const status of ["completed", "cancelled"]) {
      await assigned(c, `end-${status}`, { status, trackingOpensAt: ts(now() - MIN) });
      await db().collection("rideLocations").doc(`end-${status}`).set({ driverId: "drv1", lat: 48.8123, lng: 2.3123, ts: Timestamp.now() });
      const j = await detail(c, `end-${status}`);
      expect(j.tracking, status).toBeNull();
      expect(JSON.stringify(j), status).not.toContain("+33698765432");
      expect(JSON.stringify(j), status).not.toContain("48.8123");
    }
  });
  it("statut de réservation inconnu ou absent : toujours un statut du contrat parmi les sept (jamais d'erreur serveur ni de valeur brute)", async () => {
    const c = await mkClient("c");
    for (const status of ["refunded", "expired", "pending", "no_show", "ASSIGNED", "", 5, null, undefined, "__proto__"]) {
      const b = { userId: c.uid, status, paymentStatus: "authorized" };
      const s = clientStatusOf(b);
      expect(s === null || KNOWN.includes(s), String(status)).toBe(true);
    }
    for (const status of ["refunded", "expired", "weird"]) {
      await seedBooking(`unk-${status}`, { userId: c.uid, status, driverId: null });
      const r = await get(detailRoute, c, `unk-${status}`);
      expect(r.status, status).toBe(200);
      expect(KNOWN).toContain((await r.json()).ride.status);
    }
    expect(clientStatusOf({ status: "devis" })).toBeNull();
    expect(clientStatusOf({ status: "assigned", paymentStatus: "failed" })).toBe("cancelled");
    expect(clientStatusOf({ status: "cancelled", paymentStatus: "authorized" })).toBe("cancelled");
    expect(clientStatusOf({ status: "completed", paymentStatus: "failed" })).toBe("completed");
  });
});

// ============================================================================ Vue publique /t/{jeton}/vue

describe("GET /t/{jeton}/vue : 404 identiques, en-têtes, rien de personnel, force brute", () => {
  const vue = (token: string) => vueRoute(new Request(`http://x/t/${token}/vue`), { params: { token } });
  const snap = async (r: Response) => ({
    status: r.status,
    body: await r.json(),
    headers: [...r.headers.entries()].filter(([k]) => ["cache-control", "x-robots-tag", "referrer-policy", "content-type"].includes(k)).sort(),
  });
  async function shared(c: TestClient, id = "card_pi_s", over: Record<string, unknown> = {}) {
    await assigned(c, id, { driverEnRouteAt: ts(now()), trackingOpensAt: ts(now() - MIN), name: "Marie Secrète", phone: "+33600001111", notes: "code 4321", departCoords: { lat: 48.8111, lng: 2.3111 }, ...over });
    return (await (await req(shareRoute, c, { id, body: {} })).json()).token as string;
  }

  it("lien vivant : seuls status, étape, prénom, moto, heure d'arrivée ; aucune position ni coordonnée ; en-têtes no-store, noindex, no-referrer", async () => {
    const c = await mkClient("c", { displayName: "Marie Secrète" });
    const token = await shared(c);
    await db().collection("rideLocations").doc("card_pi_s").set({ driverId: "drv1", lat: 48.8222, lng: 2.3222, ts: Timestamp.now() });
    const r = await vue(token);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    const j = await r.json();
    expect(Object.keys(j)).toEqual(["view"]);
    expect(Object.keys(j.view).sort()).toEqual(["driverFirstName", "etaApproximate", "etaAt", "moto", "status", "stepLabel"]);
    const text = JSON.stringify(j);
    for (const leak of ["48.8222", "48.8111", "Marie", "Secrète", "+33600001111", "4321", c.uid, c.email, "card_pi_s", "drv1", "Bensalah", "+33698765432", '"lat"', '"lng"']) {
      expect(text, leak).not.toContain(leak);
    }
  });
  it("jeton inconnu, malformé, révoqué, remplacé, course terminée, annulée, autre propriétaire : même 404 (corps ET en-têtes), même sur le chemin d'erreur", async () => {
    const c = await mkClient("c");
    const reference = await snap(await vue("a".repeat(43)));
    expect(reference.status).toBe(404);
    expect(reference.headers.find(([k]) => k === "cache-control")?.[1]).toBe("no-store");
    expect(reference.headers.find(([k]) => k === "x-robots-tag")?.[1]).toMatch(/noindex/);

    const revoked = await shared(c, "r1");
    await req(unshareRoute, c, { id: "r1", method: "DELETE" });
    const oldLink = await shared(c, "r2");
    const newLink = (await (await req(shareRoute, c, { id: "r2", body: {} })).json()).token as string;
    const done = await shared(c, "r3");
    await db().collection("bookings").doc("r3").update({ status: "completed" });
    const cancelled = await shared(c, "r4");
    await db().collection("bookings").doc("r4").update({ status: "cancelled" });
    const failedPay = await shared(c, "r5");
    await db().collection("bookings").doc("r5").update({ paymentStatus: "failed" });
    const stolen = await shared(c, "r6");
    await db().collection("bookings").doc("r6").update({ userId: "autre-proprietaire" });
    const noShareId = await shared(c, "r7");
    await db().collection("bookings").doc("r7").update({ shareId: "x" });

    for (const [name, token] of Object.entries({ revoked, oldLink, done, cancelled, failedPay, stolen, noShareId, "trop court": "abc", "caractères": "é".repeat(43), "traversée": "../" + "a".repeat(40), "vide": "" })) {
      expect(await snap(await vue(token)), name).toEqual(reference);
    }
    expect((await vue(newLink)).status).toBe(200);
  });
  it("jeton hostile (types, tableaux, injection) passé directement à la route : 404 neutre, jamais 500", async () => {
    const ref = await snap(await vue("a".repeat(43)));
    for (const token of [undefined, null, 5, ["a".repeat(43)], { toString: () => "a".repeat(43) }, "a".repeat(43) + "\n", "a'; DROP", "%00".repeat(10)]) {
      const r = await vueRoute(new Request("http://x/t/x/vue"), { params: { token: token as never } });
      expect(r.status, JSON.stringify(token)).toBe(404);
      expect((await snap(r)).body).toEqual(ref.body);
    }
  });
  it("lien d'une course A inutilisable pour B ; la fin de la course tue le lien, la création d'un lien sur une course terminée est refusée (409)", async () => {
    const c = await mkClient("c");
    const tokenA = await shared(c, "ca");
    await assigned(c, "cb", { trackingOpensAt: ts(now() - MIN) });
    await db().collection("bookings").doc("cb").update({ shareId: (await db().collection("bookings").doc("ca").get()).data()!.shareId });
    expect((await vue(tokenA)).status).toBe(200);
    const view = await (await vue(tokenA)).json();
    expect(view.view.stepLabel).toBeTruthy();
    await db().collection("bookings").doc("ca").update({ status: "completed" });
    expect((await vue(tokenA)).status).toBe(404);
    const late = await req(shareRoute, c, { id: "ca", body: {} });
    expect(late.status).toBe(409);
    expect((await late.json()).code).toBe("not_shareable");
  });
  it("force brute : 150 jetons aléatoires valides en forme -> tous 404 identiques, AUCUNE limitation de débit (aucun 429) ; seul un jeton exact aboutit", async () => {
    const c = await mkClient("c");
    const token = await shared(c, "brute");
    const ref = await snap(await vue("a".repeat(43)));
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const statuses = new Set<number>();
    for (let i = 0; i < 150; i++) {
      let t = "";
      for (let k = 0; k < 43; k++) t += alphabet[Math.floor(Math.random() * 64)];
      const r = await vue(t);
      statuses.add(r.status);
      if (i % 25 === 0) expect(await snap(r)).toEqual(ref);
    }
    // Constat : pas de limitation de débit sur cette route publique (la protection repose sur les 256 bits du jeton).
    expect([...statuses]).toEqual([404]);
    // Variantes proches du vrai jeton (préfixe, dernier caractère changé, casse) : rien.
    const flip = token.slice(0, 42) + (token[42] === "A" ? "B" : "A");
    for (const t of [token.slice(0, 42), token + "A", flip, token.toLowerCase() === token ? token.toUpperCase() : token.toLowerCase()]) expect((await vue(t)).status, t).toBe(404);
    expect((await vue(token)).status).toBe(200);
  });
});

// ============================================================================ Notifications

describe("notifications client : contenu et identifiant", () => {
  const TYPES: ClientEventType[] = ["ride_accepted", "ride_en_route", "ride_arrived", "ride_started", "ride_completed", "ride_cancelled", "payment_action_required"];
  it("la donnée utile ne contient que {type, bookingId} ; aucun numéro, nom, montant, adresse ou jeton dans le texte", () => {
    const booking = {
      userId: "u1", driverId: "drv1", name: "Marie Secrète", phone: "+33600001111", depart: "3 Impasse Cachée", arrivee: "9 Rue Privée", prix: 123.45, paymentId: "pi_secret", shareId: "h".repeat(64),
      reservationDate: Timestamp.fromMillis(Date.parse("2026-12-24T10:00:00Z")), cancellation: { by: "driver_no_show", feeCents: 5000 },
    };
    for (const type of TYPES) {
      const m = clientMessage(type, "card_pi_1", booking);
      expect(Object.keys(m.data).sort(), type).toEqual(["bookingId", "type"]);
      expect(m.data).toEqual({ type, bookingId: "card_pi_1" });
      const text = JSON.stringify(m);
      for (const leak of ["Marie", "Secrète", "+33600001111", "Impasse", "Rue Privée", "123", "pi_secret", "hhhh", "5000", "drv1", "u1"]) expect(text, `${type}/${leak}`).not.toContain(leak);
    }
  });
  it("réservation sans date ou à date hostile : message valide sans « undefined », « NaN » ni « null »", () => {
    for (const reservationDate of [undefined, null, "n'importe quoi", 5, {}]) {
      for (const type of TYPES) {
        const m = clientMessage(type, "card_pi_1", { reservationDate });
        expect(`${m.title} ${m.body}`, `${type}/${String(reservationDate)}`).not.toMatch(/undefined|NaN|null|Invalid/);
        expect(m.body.endsWith("..")).toBe(false);
      }
    }
  });
});

// ============================================================================ .well-known

describe(".well-known : entrée Chauffeur intacte, entrées Client bornées, empreintes mal formées ignorées", () => {
  const FP = (seed: number) => Array.from({ length: 32 }, (_, i) => (((i + 1) * seed) % 256).toString(16).padStart(2, "0").toUpperCase()).join(":");
  const DRIVER_FP = FP(7);
  const CLIENT_FP = FP(13);
  const DRIVER_COMPONENTS = [
    { "/": "/chauffeur/inscription*", exclude: true, comment: "Inscription chauffeur : reste sur le web" },
    { "/": "/chauffeur" }, { "/": "/chauffeur/courses*" }, { "/": "/chauffeur/mes-courses*" }, { "/": "/chauffeur/profil*" }, { "/": "/chauffeur/connexion*" },
  ];

  it("AASA : l'entrée Chauffeur est strictement identique avec et sans l'entrée Client ; le Client ne couvre que /t/* (jamais /chauffeur, /admin, /api)", async () => {
    vi.stubEnv("APPLE_TEAM_ID", "ABCDE12345");
    const json = await aasa().json();
    const [driver, client] = json.applinks.details;
    expect(driver).toEqual({ appIDs: ["ABCDE12345.com.izymoto.chauffeur"], components: DRIVER_COMPONENTS });
    expect(client.appIDs).toEqual(["ABCDE12345.com.izymoto.client.staging"]);
    expect(client.components).toEqual([expect.objectContaining({ "/": "/t/*/vue", exclude: true }), expect.objectContaining({ "/": "/t/*" })]);
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await aasa().json()).applinks.details[1].appIDs).toEqual(["ABCDE12345.com.izymoto.client"]);
    expect(json.applinks.details).toHaveLength(2);
    expect(JSON.stringify(client)).not.toMatch(/chauffeur|admin|api|\*\*/);
    expect(JSON.stringify(driver)).not.toContain("client");
  });
  it("AASA : identifiant d'équipe mal formé (vide, trop court, injection) -> aucune entrée, ni Chauffeur ni Client", async () => {
    for (const bad of ["", "ABC", "ABCDE1234!", "ABCDE12345.evil", "ABCDE12345\n*", "ABCDE 12345", "é".repeat(10)]) {
      vi.stubEnv("APPLE_TEAM_ID", bad);
      expect(await aasa().json(), bad).toEqual({ applinks: { details: [] } });
    }
  });
  it("assetlinks : empreinte Client mal formée ignorée, l'entrée Chauffeur reste exactement la même", async () => {
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", DRIVER_FP);
    vi.stubEnv("ANDROID_CLIENT_SIGNING_CERT_SHA256", "");
    const baseline = await assetlinks().json();
    expect(baseline).toHaveLength(1);
    for (const bad of ["AA:BB", "ZZ:" + CLIENT_FP.slice(3), CLIENT_FP + ":00", CLIENT_FP.replace(/:/g, ""), `${CLIENT_FP};evil`, `${CLIENT_FP}\n`.replace("\n", "x"), "é".repeat(95), " , ,"]) {
      vi.stubEnv("ANDROID_CLIENT_SIGNING_CERT_SHA256", bad);
      expect(await assetlinks().json(), bad).toEqual(baseline);
    }
  });
  it("assetlinks : liste mixte valide + invalide -> seules les empreintes valides, en majuscules, sur les deux paquets Client ; Chauffeur inchangé", async () => {
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", DRIVER_FP);
    vi.stubEnv("ANDROID_CLIENT_SIGNING_CERT_SHA256", `nimporte, ${CLIENT_FP.toLowerCase()} ,AA:BB`);
    const body = await assetlinks().json();
    expect(body.map((s: any) => s.target.package_name)).toEqual(["com.izymoto.chauffeur", "com.izymoto.client.staging"]);
    expect(body[0].target.sha256_cert_fingerprints).toEqual([DRIVER_FP]);
    expect(body[1].target.sha256_cert_fingerprints).toEqual([CLIENT_FP]);
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await assetlinks().json()).map((s: any) => s.target.package_name)).toEqual(["com.izymoto.chauffeur", "com.izymoto.client"]);
    vi.stubEnv("VERCEL_ENV", "");
    expect(JSON.stringify(body[0])).not.toContain(CLIENT_FP);
    expect(JSON.stringify(body[1])).not.toContain(DRIVER_FP);
  });
  it("assetlinks : Chauffeur absent ou invalide + Client valide -> seules les entrées Client ; l'empreinte Chauffeur n'est jamais reprise pour le Client", async () => {
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", "invalide");
    vi.stubEnv("ANDROID_CLIENT_SIGNING_CERT_SHA256", CLIENT_FP);
    expect((await assetlinks().json()).map((s: any) => s.target.package_name)).toEqual(["com.izymoto.client.staging"]);
    vi.stubEnv("ANDROID_SIGNING_CERT_SHA256", DRIVER_FP);
    vi.stubEnv("ANDROID_CLIENT_SIGNING_CERT_SHA256", "");
    expect((await assetlinks().json()).map((s: any) => s.target.package_name)).toEqual(["com.izymoto.chauffeur"]);
    for (const res of [assetlinks(), aasa()]) {
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("location")).toBeNull();
    }
  });
});
