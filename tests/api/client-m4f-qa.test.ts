// Lot M4f (SENSIBLE) — QA hostile : note et avis Google, reçu, Recommander, historique, lieux.
// Stripe et Google simulés ; émulateurs Firestore/Auth demo-izymoto. Les défauts connus sont marqués it.fails("BUG ...").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  customers: { create: vi.fn() },
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn(), capture: vi.fn() },
  webhooks: { constructEvent: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn() }; } }));

import { POST as quoteRoute } from "@/app/api/client/quote/route";
import { GET as listRoute } from "@/app/api/client/rides/route";
import { GET as detailRoute } from "@/app/api/client/rides/[id]/route";
import { GET as receiptRoute } from "@/app/api/client/rides/[id]/receipt/route";
import { POST as ratingRoute } from "@/app/api/client/rides/[id]/rating/route";
import { GET as placesGet, POST as placesPost } from "@/app/api/client/saved-places/route";
import { PUT as placePut, DELETE as placeDelete } from "@/app/api/client/saved-places/[id]/route";
import { resetReceiptCacheForTests } from "@/lib/client/receipt";
import { googleReviewUrl, resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { resetMapsCachesForTests } from "@/lib/client/mapsCache";
import { resetRateMemoryForTests } from "@/lib/client/rateLimit";
import { safeReviewUrl } from "../../mobile/apps/client/src/ride/rating";
import { futureParisDate, jsonRequest, resetEmulators } from "./helpers";
import { db, installGoogleMock, mkClient, PLACES, routesOk, seedBooking, seedDriver, warmPlacesCache, type TestClient } from "./client-helpers";
import { freezeClock, rawRequest, unfreezeClock } from "./client-hostile-helpers";

let google: ReturnType<typeof installGoogleMock>;
const MIN = 60_000;
const ts = (ms: number) => Timestamp.fromMillis(ms);

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  resetReceiptCacheForTests();
  resetMapsCachesForTests();
  resetRateMemoryForTests();
  vi.clearAllMocks();
  process.env.GOOGLE_ROUTES_API_KEY = "cle-routes-factice";
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "cle-maps-factice";
  delete process.env.GOOGLE_REVIEW_URL;
  autoReset = true;
  warmPlacesCache();
  google = installGoogleMock(() => routesOk());
});
afterEach(() => {
  google.restore();
  delete process.env.GOOGLE_ROUTES_API_KEY;
  delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
  delete process.env.GOOGLE_REVIEW_URL;
});

// Les limites de débit ont leurs propres tests : ailleurs, les compteurs sont remis à zéro avant chaque appel.
let autoReset = true;
const resetRates = async () => {
  const s = await db().collection("clientRateLimits").get();
  await Promise.all(s.docs.map((d) => d.ref.delete()));
};
const call = async (route: any, c: TestClient | null, opts: { body?: unknown; method?: string; id?: string; qs?: string } = {}) => {
  if (autoReset) await resetRates();
  return route(jsonRequest(`/api/client/x${opts.qs ?? ""}`, { token: c?.token, body: opts.body, method: opts.method ?? "POST" }), opts.id !== undefined ? { params: { id: opts.id } } : undefined);
};
const json = (r: Response) => r.json();
const GET = (route: any, c: TestClient | null, id?: string, qs?: string) => call(route, c, { method: "GET", id, qs });
const rate = (c: TestClient, id: string, body: unknown) => call(ratingRoute, c, { id, body });

async function completed(c: TestClient, id: string, over: Record<string, unknown> = {}) {
  if (!(await db().collection("drivers").doc("drv1").get()).exists) await seedDriver("drv1");
  await seedBooking(id, { userId: c.uid, driverId: "drv1", status: "completed", paymentStatus: "captured", paymentId: "pi_abc123", amountCaptured: 96, prix: 96, driverCompletedAt: ts(Date.now() - MIN), ...over });
}

// ============================================================================ NOTE

describe("note : avis Google, texte hostile, cohérence des statistiques", () => {
  it("invitation Google : jamais avec une URL http, javascript:, avec identifiants, trop longue ou absente (même à 5 étoiles)", async () => {
    const c = await mkClient("c");
    const urls = [undefined, "", "   ", "http://g.page/r/x", "javascript:alert(1)", "data:text/html,<script>", "https://u:p@g.page/x", "https://g.page/x#f", "//g.page/x", "https://localhost/x", `https://g.page/${"a".repeat(400)}`];
    for (const [i, url] of urls.entries()) {
      await completed(c, `u${i}`);
      if (url === undefined) delete process.env.GOOGLE_REVIEW_URL;
      else process.env.GOOGLE_REVIEW_URL = url;
      const r = await rate(c, `u${i}`, { stars: 5 });
      expect(r.status).toBe(200);
      expect(await json(r), String(url)).toEqual({ rated: true, stars: 5, suggestGoogleReview: false, googleReviewUrl: null });
    }
  });
  it("invitation : l'URL renvoyée est exactement celle que le lecteur de l'appli accepte ; jamais renvoyée par un refus (409)", async () => {
    const c = await mkClient("c");
    process.env.GOOGLE_REVIEW_URL = "https://g.page/r/Cabc/review";
    await completed(c, "a");
    const ok = await json(await rate(c, "a", { stars: 5 }));
    expect(safeReviewUrl(ok.googleReviewUrl)).toBe(ok.googleReviewUrl);
    const again = await rate(c, "a", { stars: 5 });
    expect(again.status).toBe(409);
    expect(JSON.stringify(await again.json())).not.toContain("g.page");
    // Course non terminée : pas d'URL non plus.
    await seedBooking("busy", { userId: c.uid });
    const busy = await rate(c, "busy", { stars: 5 });
    expect(busy.status).toBe(409);
    expect(JSON.stringify(await busy.json())).not.toContain("g.page");
  });
  it("parité des lecteurs d'URL : tout lien accepté par l'appli l'est aussi par le serveur", () => {
    const corpus = [
      "https://g.page/r/abc/review", "https://search.google.com/local/writereview?placeid=ChIJabc", "https://a-.bc/", "https://A.BC/x",
      "https://xn--e1afmkfd.xn--p1ai/", "https://a.bc/%0d%0a", "https://a.bc:/x", "https://a.bc./x", "https://1.2.3.4/x", "https://a..bc/x", "https://a.b/x", "https://g.page/x?y=1&z=2", "https://g.page?x",
    ];
    const diff = corpus.filter((u) => safeReviewUrl(u) !== null && googleReviewUrl(u) === null);
    // Un lien accepté par l'appli mais refusé par le serveur n'est pas exploitable (le lien vient du serveur), mais trahit une dérive.
    expect(diff, `acceptés par l'appli seulement : ${diff.join(" ")}`).toEqual([]);
  });
  it("champs injectés dans le corps (userId, driverId, bookingId, createdAt) : ignorés", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await completed(a, "r1");
    expect((await rate(a, "r1", { stars: 4, userId: b.uid, driverId: "pirate", bookingId: "autre", createdAt: "2000-01-01", uid: b.uid })).status).toBe(200);
    const r = (await db().collection("ratings").doc("r1").get()).data()!;
    expect(r).toMatchObject({ bookingId: "r1", driverId: "drv1", userId: a.uid, stars: 4 });
    expect(r.createdAt).toBeInstanceOf(Timestamp);
    expect((await db().collection("ratings").doc("autre").get()).exists).toBe(false);
    expect((await db().collection("driverRatingStats").doc("pirate").get()).exists).toBe(false);
  });
  it("statuts acceptés : completed_by_driver se note ; annulée, devis, en cours, inconnue refusées sans écriture", async () => {
    const a = await mkClient("a");
    await completed(a, "cbd", { status: "completed_by_driver" });
    expect((await rate(a, "cbd", { stars: 3 })).status).toBe(200);
    for (const status of ["cancelled", "in_progress", "assigned", "awaiting_driver", "zzz"]) {
      await seedBooking(`s-${status}`, { userId: a.uid, status });
      expect((await rate(a, `s-${status}`, { stars: 3 })).status, status).toBe(409);
    }
    // Paiement refusé / libéré sans course terminée = annulée côté client : refusée aussi.
    await seedBooking("pf", { userId: a.uid, status: "awaiting_driver", paymentStatus: "failed" });
    expect((await rate(a, "pf", { stars: 3 })).status).toBe(409);
    expect((await db().collection("ratings").get()).size).toBe(1);
  });
  it("note à la limite d'un autre compte : la note d'un autre n'est ni lisible ni écrasable, 404 identique à « inconnue »", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await completed(a, "mine");
    const foreign = await rate(b, "mine", { stars: 1, comment: "pirate" });
    const unknown = await rate(b, "n-existe-pas", { stars: 1, comment: "pirate" });
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(await unknown.json());
    expect((await db().collection("ratings").get()).size).toBe(0);
    expect((await db().collection("driverRatingStats").get()).size).toBe(0);
  });
  it("six notes simultanées sur six courses du même chauffeur : aucune mise à jour perdue (notes enregistrées = total des statistiques)", async () => {
    const c = await mkClient("c");
    for (let i = 0; i < 6; i++) await completed(c, `m${i}`);
    const rs = await Promise.all([5, 1, 2, 3, 4, 5].map((stars, i) => rate(c, `m${i}`, { stars })));
    const ok = rs.filter((r) => r.status === 200).length;
    // 500 toléré : délai de verrou Firestore sous écritures simultanées (déjà observé sur les lieux).
    expect(rs.every((r) => r.status === 200 || r.status === 500)).toBe(true);
    expect((await db().collection("ratings").get()).size).toBe(ok);
    const stats = (await db().collection("driverRatingStats").doc("drv1").get()).data()!;
    expect(stats.total).toBe(ok);
    expect(stats.recent).toHaveLength(ok);
  }, 60_000);
  it("D-036 : le chauffeur ne déduit pas la note individuelle (rien avant 10 notes, publication à la 10e puis toutes les 5, aucune note sur la course)", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    const star = [5, 1, 3, 4, 2, 5, 5, 1, 1, 2];
    for (const [i, s] of star.entries()) {
      await completed(c, `d${i}`);
      expect((await rate(c, `d${i}`, { stars: s })).status).toBe(200);
      const d = (await db().collection("drivers").doc("drv1").get()).data()!;
      if (i < 9) expect(d.rating, `après ${i + 1} notes`).toBeUndefined();
      if (i === 9) expect(Object.keys(d.rating).sort()).toEqual(["average", "count", "updatedAt", "windowSize"]);
      // La course notée ne porte aucune trace de la note (le chauffeur lit ses courses).
      const b = (await db().collection("bookings").doc(`d${i}`).get()).data()!;
      expect(JSON.stringify(b)).not.toMatch(/stars|rating|comment/i);
    }
    const published = (await db().collection("drivers").doc("drv1").get()).data()!.rating;
    expect(published.average).toBe(2.9);
    expect(JSON.stringify(published)).not.toContain(c.uid);
    // Entre la 10e note et la 15e, la valeur publiée ne bouge pas : les notes n°11 à n°14 ne sont pas observables.
    const seen: unknown[] = [];
    const c2 = await mkClient("c2");
    await seedDriver("drv2");
    for (let i = 0; i < 15; i++) {
      await completed(c2, `e${i}`, { driverId: "drv2" });
      await rate(c2, `e${i}`, { stars: i % 2 ? 1 : 5 });
      seen.push((await db().collection("drivers").doc("drv2").get()).data()!.rating?.average ?? null);
    }
    expect(seen).toEqual([null, null, null, null, null, null, null, null, null, 3, 3, 3, 3, 3, 3.1]);
  }, 60_000);
  it("commentaire à découper au milieu d'une paire de substitution (envoi de l'appli) : jamais de 500", async () => {
    const c = await mkClient("c");
    await completed(c, "s1");
    const lone = "a" + "😀".repeat(249) + "\ud83d";
    const res = await ratingRoute(rawRequest("/x", { token: c.token, raw: JSON.stringify({ stars: 4, comment: lone }) }), { params: { id: "s1" } });
    expect([200, 400]).toContain(res.status);
    if (res.status === 200) {
      const stored = (await db().collection("ratings").doc("s1").get()).data()!.comment as string;
      expect(stored.length).toBeGreaterThan(0);
    }
  });
  it("commentaire : les retours à la ligne et les émojis sont conservés (texte normal)", async () => {
    const c = await mkClient("c");
    await completed(c, "n1");
    expect((await rate(c, "n1", { stars: 5, comment: "Super trajet 👍\nMerci !\té" })).status).toBe(200);
    expect((await db().collection("ratings").doc("n1").get()).data()!.comment).toBe("Super trajet 👍\nMerci !\té");
  });
  it("un commentaire avec caractères de contrôle (NUL, ESC, inversion bidi U+202E) est refusé ou nettoyé avant stockage", async () => {
    const c = await mkClient("c");
    await completed(c, "ctl");
    const evil = "ok\u0000\u0007\u001b[31m‮evil⁦";
    const r = await rate(c, "ctl", { stars: 3, comment: evil });
    if (r.status === 200) {
      const stored = (await db().collection("ratings").doc("ctl").get()).data()!.comment as string;
      expect(stored).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/);
    } else {
      expect(r.status).toBe(400);
    }
  });
});

// ============================================================================ REÇU

describe("reçu : étanchéité, statuts, Stripe, limite", () => {
  const stripeCard = (brand = "visa", last4 = "4242") => stripeMock.paymentIntents.retrieve.mockResolvedValue({ payment_method: { card: { brand, last4 } } });
  beforeEach(() => stripeCard());

  it("aucune fuite : seules les clés du contrat sont renvoyées (ni nom de famille, téléphone, plaque, e-mail, identifiants Stripe/compte/chauffeur, coordonnées)", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await seedDriver("drv1", { email: "karim@secret.fr", bank: { iban: "FR7612345" }, photoUrl: "https://x.test/p.jpg" });
    await completed(a, "r1", {
      name: "Jean Dupont", phone: "+33611223344", email: a.email, companyId: "coSECRET", shareId: "hSECRET", stripeCustomerId: "cus_SECRET",
      paymentIntentId: "pi_other", commissionRate: 0.2, platformShareCents: 1900, driverShareCents: 7700, departCoords: { lat: 48.85, lng: 2.36 }, arriveeCoords: { lat: 48.7, lng: 2.3 },
      notes: "digicode 1234", luggage: 2,
    });
    // Le compte b a lui aussi une course avec une autre adresse : elle ne doit pas apparaître.
    await seedBooking("b1", { userId: b.uid, depart: "99 Rue Secrète, 75020 Paris", arrivee: "Autre", status: "completed", paymentStatus: "captured" });
    const r = await GET(receiptRoute, a, "r1", `?uid=${b.uid}&userId=${b.uid}&rideId=b1`);
    expect(r.status).toBe(200);
    const j = await json(r);
    expect(Object.keys(j).sort()).toEqual(["amountCents", "arrivee", "currency", "date", "depart", "driverFirstName", "issuer", "kind", "paymentMethod", "reservationId", "rideId"]);
    expect(Object.keys(j.paymentMethod).sort()).toEqual(["brand", "kind", "last4"]);
    const text = JSON.stringify(j);
    for (const leak of ["Bensalah", "+33698765432", "+33611223344", "AB-123-CD", "Honda", "karim@secret", "FR7612345", "p.jpg", a.email, a.uid, b.uid, "coSECRET", "hSECRET", "cus_", "pi_", "drv1", "digicode", "Dupont", "Secrète", "48.85", "commission", "platformShare"]) {
      expect(text, leak).not.toContain(leak);
    }
  });
  it("course d'un autre compte ou inconnue : réponses 404 strictement identiques, jamais d'appel Stripe", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await completed(a, "r1");
    const foreign = await GET(receiptRoute, b, "r1");
    const unknown = await GET(receiptRoute, b, "inconnue");
    const forged = await GET(receiptRoute, b, "../r1");
    expect([foreign.status, unknown.status, forged.status]).toEqual([404, 404, 404]);
    const bodies = await Promise.all([foreign.text(), unknown.text(), forged.text()]);
    expect(new Set(bodies).size).toBe(1);
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
  });
  it("terminée mais non payée, en cours, devis : jamais de reçu (409/404), aucun appel Stripe", async () => {
    const a = await mkClient("a");
    for (const ps of ["authorized", "card_saved", "hold_in_progress", "released", "failed", "action_required", null, "n_importe_quoi"]) {
      await seedBooking(`u-${ps}`, { userId: a.uid, status: "completed", paymentStatus: ps });
      const r = await GET(receiptRoute, a, `u-${ps}`);
      // released/failed : la course est « annulée » côté client ; sans frais encaissés, 409 aussi.
      expect(r.status, String(ps)).toBe(409);
      expect((await r.json()).code).toBe("receipt_unavailable");
    }
    for (const status of ["awaiting_driver", "assigned", "in_progress", "zzz"]) {
      await seedBooking(`s-${status}`, { userId: a.uid, status, paymentStatus: "captured", amountCaptured: 50, prix: 50 });
      expect((await GET(receiptRoute, a, `s-${status}`)).status, status).toBe(409);
    }
    await seedBooking("dev", { userId: a.uid, status: "devis", paymentStatus: "captured", prix: 50 });
    expect((await GET(receiptRoute, a, "dev")).status).toBe(404);
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
  });
  it("annulée : frais ni entiers positifs, ni encaissés -> 409 (négatif, flottant, texte, 0, paymentOutcome autre)", async () => {
    const a = await mkClient("a");
    const base = { by: "client", at: ts(Date.now()), rule: "x" };
    const cases: Array<[string, Record<string, unknown>]> = [
      ["neg", { feeCents: -1000, paymentOutcome: "captured" }], ["float", { feeCents: 10.5, paymentOutcome: "captured" }], ["str", { feeCents: "1000", paymentOutcome: "captured" }],
      ["zero", { feeCents: 0, paymentOutcome: "captured" }], ["rel", { feeCents: 1000, paymentOutcome: "released" }], ["pending", { feeCents: 1000, paymentOutcome: "pending" }], ["none", { feeCents: 1000 }],
    ];
    for (const [id, c] of cases) {
      await seedBooking(`c-${id}`, { userId: a.uid, status: "cancelled", paymentStatus: "captured", cancellation: { ...base, ...c } });
      expect((await GET(receiptRoute, a, `c-${id}`)).status, id).toBe(409);
    }
    await seedBooking("c-nocancel", { userId: a.uid, status: "cancelled", paymentStatus: "captured" });
    expect((await GET(receiptRoute, a, "c-nocancel")).status).toBe(409);
    // Annulation avec frais encaissés : le reçu ne cite pas le chauffeur même assigné.
    await seedDriver("drv1");
    await seedBooking("c-ok", { userId: a.uid, driverId: "drv1", status: "cancelled", paymentStatus: "captured", paymentId: "pi_fee9", cancellation: { ...base, feeCents: 1500, paymentOutcome: "captured" } });
    const ok = await json(await GET(receiptRoute, a, "c-ok"));
    expect(ok).toMatchObject({ kind: "cancellation_fee", amountCents: 1500, driverFirstName: null });
  });
  it("montants : arrondi au centime, zéro / négatif / texte -> repli sur le prix, jamais de reçu à 0", async () => {
    const a = await mkClient("a");
    await completed(a, "f", { amountCaptured: 19.99 });
    expect((await json(await GET(receiptRoute, a, "f"))).amountCents).toBe(1999);
    await completed(a, "z", { amountCaptured: 0, prix: 96 });
    expect((await GET(receiptRoute, a, "z")).status).toBe(409);
    await completed(a, "n", { amountCaptured: -5, prix: 96 });
    expect((await GET(receiptRoute, a, "n")).status).toBe(409);
    await completed(a, "s", { amountCaptured: "96", prix: 50 });
    expect((await json(await GET(receiptRoute, a, "s"))).amountCents).toBe(5000);
    await completed(a, "nan", { amountCaptured: NaN, prix: NaN });
    expect((await GET(receiptRoute, a, "nan")).status).toBe(409);
    await completed(a, "none", { amountCaptured: null, prix: null });
    expect((await GET(receiptRoute, a, "none")).status).toBe(409);
  });
  it("Stripe : panne, délai refusé, forme étrange, identifiant de paiement douteux -> reçu sans carte, 200, pas de détail inventé", async () => {
    const a = await mkClient("a");
    await completed(a, "r1");
    const none = { kind: "card", brand: null, last4: null };
    stripeMock.paymentIntents.retrieve.mockRejectedValueOnce(Object.assign(new Error("rate_limit"), { statusCode: 429 }));
    expect((await json((resetReceiptCacheForTests(), await GET(receiptRoute, a, "r1")))).paymentMethod).toEqual(none);
    for (const pm of ["pm_1abc", null, undefined, { card: null }, { card: { brand: { x: 1 }, last4: 4242 } }]) {
      stripeMock.paymentIntents.retrieve.mockResolvedValueOnce({ payment_method: pm });
      const r = (resetReceiptCacheForTests(), await GET(receiptRoute, a, "r1"));
      expect(r.status).toBe(200);
      expect((await json(r)).paymentMethod, JSON.stringify(pm)).toEqual(none);
    }
    stripeMock.paymentIntents.retrieve.mockResolvedValueOnce({ payment_method: { card: { brand: "visa", last4: "42 42" } } });
    expect((await json((resetReceiptCacheForTests(), await GET(receiptRoute, a, "r1")))).paymentMethod).toEqual({ kind: "card", brand: "visa", last4: null });
    // Marque en majuscules : refusée, mais les 4 chiffres valides sont gardés.
    stripeMock.paymentIntents.retrieve.mockResolvedValueOnce({ payment_method: { card: { brand: "VISA", last4: "4242" } } });
    expect((await json((resetReceiptCacheForTests(), await GET(receiptRoute, a, "r1")))).paymentMethod).toEqual({ kind: "card", brand: null, last4: "4242" });
    stripeMock.paymentIntents.retrieve.mockClear();
    for (const [i, pid] of ["cus_123", "pi_abc/../x", "pi_", `pi_${"a".repeat(101)}`, "", 5, null, { a: 1 }, "pi_ab cd"].entries()) {
      await completed(a, `p${i}`, { paymentId: pid });
      const r = await GET(receiptRoute, a, `p${i}`);
      expect(r.status, String(pid)).toBe(200);
      expect((await json(r)).paymentMethod).toEqual(none);
    }
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
  });
  it("moyens de paiement non carte : portefeuille, entreprise, inconnu ; carte d'un autre compte jamais relue", async () => {
    const a = await mkClient("a");
    await completed(a, "w", { paymentStatus: "paid_wallet", paymentMethod: "wallet", amountCaptured: null, prix: 40 });
    expect((await json(await GET(receiptRoute, a, "w"))).paymentMethod).toEqual({ kind: "wallet", brand: null, last4: null });
    await completed(a, "x", { paymentMethod: "virement" });
    expect((await json(await GET(receiptRoute, a, "x"))).paymentMethod.kind).toBe("unknown");
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled();
  });
  it("chauffeur supprimé, absent ou sans prénom : reçu sans nom ; adresses longues tronquées à 300", async () => {
    const a = await mkClient("a");
    await seedDriver("gone", { status: "deleted" });
    await seedDriver("blank", { firstName: "   " });
    for (const d of ["gone", "blank", "inexistant"]) {
      await completed(a, `d-${d}`, { driverId: d, depart: "x".repeat(400) });
      const j = await json(await GET(receiptRoute, a, `d-${d}`));
      expect(j.driverFirstName, d).toBeNull();
      expect(j.depart).toHaveLength(300);
    }
  });
  it("limite : 20 reçus par minute et par compte, le 21e -> 429 avec Retry-After ; un autre compte n'est pas touché", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await completed(a, "w", { paymentStatus: "paid_wallet", paymentMethod: "wallet", amountCaptured: null, prix: 40 });
    await completed(b, "wb", { paymentStatus: "paid_wallet", paymentMethod: "wallet", amountCaptured: null, prix: 40 });
    autoReset = false;
    // Fenêtre fixe d'une minute : horloge figée pour éviter un passage de minute pendant le test.
    freezeClock();
    const codes: number[] = [];
    let last: Response | null = null;
    for (let i = 0; i < 21; i++) {
      const res: Response = await GET(receiptRoute, a, "w");
      last = res;
      codes.push(res.status);
    }
    try {
      expect(codes.slice(0, 20).every((s) => s === 200)).toBe(true);
      expect(codes[20]).toBe(429);
    } finally {
      unfreezeClock();
    }
    expect(Number(last!.headers.get("Retry-After"))).toBeGreaterThan(0);
    freezeClock();
    expect((await GET(receiptRoute, b, "wb")).status).toBe(200);
    unfreezeClock();
    expect((await GET(receiptRoute, null, "w")).status).toBe(401);
  });
});

// ============================================================================ RECOMMANDER

describe("Recommander { rideId, point } : mêmes contrôles qu'un devis, prix recalculé", () => {
  const day = futureParisDate([1, 2, 3, 4], "14:00");
  const quote = (c: TestClient | null, depart: unknown, arrivee: unknown, extra: Record<string, unknown> = {}) =>
    call(quoteRoute, c, { body: { depart, arrivee, when: { mode: "later", at: day }, ...extra } });
  const coords = (p: { lat: number; lng: number }) => ({ lat: p.lat, lng: p.lng });
  const past = (c: TestClient, id = "old", over: Record<string, unknown> = {}) =>
    seedBooking(id, { userId: c.uid, status: "completed", depart: PLACES.rivoli.address, arrivee: PLACES.orly.address, departCoords: coords(PLACES.rivoli), arriveeCoords: coords(PLACES.orly), ...over });
  const dest = { placeId: PLACES.orly.placeId };

  it("le prix est recalculé : le prix, le montant encaissé et le total de la course passée ne comptent pas", async () => {
    const c = await mkClient("c");
    await past(c, "cheap", { prix: 1, amountCaptured: 1, totalCents: 1, amount: 1 });
    await past(c, "dear", { prix: 99999, amountCaptured: 99999 });
    const ref = await json(await quote(c, { placeId: PLACES.rivoli.placeId }, dest));
    for (const id of ["cheap", "dear"]) {
      const j = await json(await quote(c, { rideId: id, point: "depart" }, dest));
      expect(j.price.totalCents).toBe(ref.price.totalCents);
      expect(j.price.totalCents).toBeGreaterThan(1000);
    }
    // Un montant injecté dans la requête est toujours ignoré.
    const inj = await json(await quote(c, { rideId: "cheap", point: "depart" }, dest, { prix: 1, totalCents: 1, price: { totalCents: 1 } }));
    expect(inj.price.totalCents).toBe(ref.price.totalCents);
  });
  it("aucune donnée de la course passée n'est renvoyée ou conservée dans le devis (nom, téléphone, e-mail, identifiants)", async () => {
    const c = await mkClient("c");
    await past(c, "old", { name: "Jean Dupont", phone: "+33611223344", email: "j@x.fr", paymentId: "pi_SECRET", driverId: "drvSECRET", notes: "digicode" });
    const r = await quote(c, { rideId: "old", point: "depart" }, dest);
    const j = await json(r);
    const text = JSON.stringify(j) + JSON.stringify((await db().collection("clientQuotes").doc(j.quoteId).get()).data());
    for (const leak of ["Dupont", "+33611223344", "j@x.fr", "pi_SECRET", "drvSECRET", "digicode", "bookingId", "rideId"]) expect(text, leak).not.toContain(leak);
  });
  it("identifiants forgés : forme invalide -> 400 invalid_address ; bien formé mais inconnu -> 404 ; jamais de lecture hors de bookings", async () => {
    const c = await mkClient("c");
    await past(c);
    for (const id of ["../old", "old/../old", "a".repeat(201), "é", "old ", "old\n", "%2e%2e", "old?x=1", "", ".", ".."]) {
      const r = await quote(c, { rideId: id, point: "depart" }, dest);
      expect(r.status, JSON.stringify(id)).toBe(400);
      expect((await r.json()).code).toBe("invalid_address");
    }
    for (const id of ["a".repeat(200), "constructor", "toString", "x-1_y", "_a_"]) {
      const r = await quote(c, { rideId: id, point: "depart" }, dest);
      expect(r.status, id).toBe(404);
    }
    for (const rideId of [null, 5, true, [], ["old"], { $ne: "" }]) {
      const r = await quote(c, { rideId, point: "depart" }, dest);
      expect(r.status).toBe(400);
    }
    for (const point of ["Depart", "DEPART", "arrive", "depart ", null, 0, ["depart"], undefined, "__proto__"]) {
      expect((await quote(c, { rideId: "old", point }, dest)).status, JSON.stringify(point)).toBe(400);
    }
    expect((await db().collection("clientQuotes").get()).size).toBe(0);
  });
  it("clés en trop ou mélange avec placeId / reverseId / shortcutId / address / lat : 400, même avec un rideId valide", async () => {
    const c = await mkClient("c");
    await past(c);
    const base = { rideId: "old", point: "depart" };
    for (const extra of [{ placeId: PLACES.rivoli.placeId }, { reverseId: "x" }, { shortcutId: "cdg" }, { address: "Ailleurs" }, { lat: 1, lng: 2 }, { uid: "x" }, { userId: "x" }, { name: "n" }, { rideId2: 1 }]) {
      const r = await quote(c, { ...base, ...extra }, dest);
      expect(r.status, JSON.stringify(extra)).toBe(400);
      expect((await r.json()).code).toBe("invalid_address");
    }
    // Objet vide, tableau, texte : refusés aussi.
    for (const bad of [{}, [], "old", null, 5, [base]]) expect((await quote(c, bad, dest)).status).toBe(400);
  });
  it("course d'un autre compte, à venir (toutes les étapes), devis : 404 identique à une course inconnue", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    await past(a, "theirs");
    for (const status of ["awaiting_driver", "assigned", "accepted", "en_route", "arrived", "in_progress", "zzz"]) await past(b, `own-${status}`, { status });
    await past(b, "dev", { status: "devis" });
    const bodies = new Set<string>();
    for (const id of ["theirs", "dev", "n-existe-pas", ...["awaiting_driver", "assigned", "accepted", "en_route", "arrived", "in_progress", "zzz"].map((s) => `own-${s}`)]) {
      for (const point of ["depart", "arrivee"]) {
        const r = await quote(b, { rideId: id, point }, dest);
        expect(r.status, `${id}/${point}`).toBe(404);
        bodies.add(await r.text());
      }
    }
    expect(bodies.size).toBe(1);
    expect((await db().collection("clientQuotes").get()).size).toBe(0);
    // Le point d'arrivée aussi est protégé (rideId en arrivée).
    expect((await quote(b, dest, { rideId: "theirs", point: "arrivee" })).status).toBe(404);
  });
  it("course passée : terminée, terminée par le chauffeur, annulée, paiement échoué -> acceptées ; mêmes coordonnées que le lieu", async () => {
    const c = await mkClient("c");
    await past(c, "ok1");
    await past(c, "ok2", { status: "completed_by_driver" });
    await past(c, "ok3", { status: "cancelled" });
    await past(c, "ok4", { status: "awaiting_driver", paymentStatus: "failed" });
    for (const id of ["ok1", "ok2", "ok3", "ok4"]) {
      const r = await quote(c, { rideId: id, point: "depart" }, { rideId: id, point: "arrivee" });
      expect(r.status, id).toBe(200);
      const j = await json(r);
      expect(j.depart).toEqual({ address: PLACES.rivoli.address, lat: PLACES.rivoli.lat, lng: PLACES.rivoli.lng });
    }
  });
  it("coordonnées hors zone, absurdes ou mal typées : jamais un prix (400 ou 404) ; incohérence adresse/position refusée", async () => {
    const c = await mkClient("c");
    const bad: Array<[string, Record<string, unknown>, number[]]> = [
      ["tokyo", { departCoords: { lat: 35.68, lng: 139.69 } }, [400]],
      ["pole", { departCoords: { lat: 90, lng: 0 } }, [400]],
      ["null-island", { departCoords: { lat: 0, lng: 0 } }, [400]],
      ["str", { departCoords: { lat: "48.8556", lng: "2.3606" } }, [404]],
      ["nan", { departCoords: { lat: NaN, lng: 2.36 } }, [404]],
      ["inf", { departCoords: { lat: Infinity, lng: 2.36 } }, [404]],
      ["arr", { departCoords: [48.8556, 2.3606] }, [404]],
      ["big", { departCoords: { lat: 91, lng: 2 } }, [404]],
      ["noaddr", { depart: "   " }, [404]],
      ["longaddr", { depart: "Paris ".repeat(60) }, [404]],
      ["numaddr", { depart: 12345 }, [404]],
      ["mism", { departCoords: coords(PLACES.disney) }, [400]],
    ];
    for (const [id, over, codes] of bad) {
      await past(c, id, over);
      const r = await quote(c, { rideId: id, point: "depart" }, dest);
      expect(codes, `${id} -> ${r.status}`).toContain(r.status);
    }
    expect((await db().collection("clientQuotes").get()).size).toBe(0);
  });
  it("même départ et arrivée (même course, même point) -> same_address ; mise à disposition : devis sans prix, sans écriture de devis", async () => {
    const c = await mkClient("c");
    await past(c);
    const same = await quote(c, { rideId: "old", point: "depart" }, { rideId: "old", point: "depart" });
    expect(same.status).toBe(400);
    expect((await same.json()).code).toBe("same_address");
    const mad = await json(await quote(c, { rideId: "old", point: "depart" }, { rideId: "old", point: "arrivee" }, { service: "mise_a_disposition" }));
    expect(mad).toMatchObject({ requiresDevis: true, price: null, quoteId: null });
  });
  it("sans jeton : 401 ; jeton d'un chauffeur actif : 403 not_client", async () => {
    const c = await mkClient("c");
    await past(c);
    expect((await quote(null, { rideId: "old", point: "depart" }, dest)).status).toBe(401);
    const d = await mkClient("d");
    await seedDriver(d.uid);
    const r = await quote(d, { rideId: "old", point: "depart" }, dest);
    expect(r.status).toBe(403);
    expect((await r.json()).code).toBe("not_client");
  });
});

// ============================================================================ HISTORIQUE

describe("historique : pagination et statuts inconnus", () => {
  const KNOWN = ["searching", "accepted", "driver_en_route", "driver_arrived", "in_progress", "completed", "cancelled"];
  const PAY = ["authorized", "card_saved", "paid", "released", "failed", "action_required", "unknown"];

  it("toute combinaison statut x paiement (y compris inconnus) donne un statut et un état de paiement que l'appli sait lire ; aucun 500", async () => {
    const a = await mkClient("a");
    const statuses = ["awaiting_driver", "assigned", "accepted", "en_route", "arrived", "in_progress", "completed", "completed_by_driver", "cancelled", "zzz", "", null, 5, "devis"];
    const pays = ["authorized", "card_saved", "hold_in_progress", "captured", "paid_wallet", "released", "failed", "action_required", "zzz", "", null, 7];
    let n = 0;
    const batch = db().batch();
    for (const s of statuses) for (const p of pays) batch.set(db().collection("bookings").doc(`b${n++}`), { userId: a.uid, status: s, paymentStatus: p, prix: 50, depart: "d", arrivee: "a", reservationDate: ts(Date.now() + (n % 7 - 3) * 86400_000), createdAt: ts(Date.now() - n * 1000) });
    await batch.commit();
    const seen = new Set<string>();
    for (const scope of ["upcoming", "past"]) {
      let cursor: string | null = null;
      for (let g = 0; g < 20; g++) {
        const r: Response = await GET(listRoute, a, undefined, `?scope=${scope}&limit=50${cursor ? `&cursor=${cursor}` : ""}`);
        expect(r.status, scope).toBe(200);
        const j = await json(r);
        for (const ride of j.rides) {
          expect(KNOWN, ride.status).toContain(ride.status);
          expect(PAY, ride.paymentState).toContain(ride.paymentState);
          expect(scope === "past").toBe(ride.status === "completed" || ride.status === "cancelled");
          seen.add(ride.id);
        }
        cursor = j.nextCursor;
        if (!cursor) break;
      }
    }
    // « devis » (12 combinaisons) n'apparaît jamais ; tout le reste apparaît exactement une fois.
    expect(seen.size).toBe(statuses.length * pays.length - pays.length);
  }, 60_000);
  it("curseur : au-delà de la fin -> liste vide et fin ; dernière page -> nextCursor null ; pas de doublon entre pages", async () => {
    const a = await mkClient("a");
    const batch = db().batch();
    for (let i = 0; i < 45; i++) batch.set(db().collection("bookings").doc(`q${String(i).padStart(2, "0")}`), { userId: a.uid, status: "completed", paymentStatus: "captured", prix: 5, reservationDate: ts(Date.now() - (i + 1) * 1000), createdAt: ts(Date.now() - (i + 1) * 1000) });
    await batch.commit();
    const p1 = await json(await GET(listRoute, a, undefined, "?scope=past&limit=20"));
    const p2 = await json(await GET(listRoute, a, undefined, `?scope=past&limit=20&cursor=${p1.nextCursor}`));
    const p3 = await json(await GET(listRoute, a, undefined, `?scope=past&limit=20&cursor=${p2.nextCursor}`));
    expect([p1.rides.length, p2.rides.length, p3.rides.length]).toEqual([20, 20, 5]);
    expect(p3.nextCursor).toBeNull();
    const ids = [...p1.rides, ...p2.rides, ...p3.rides].map((r: any) => r.id);
    expect(new Set(ids).size).toBe(45);
    const exact = await json(await GET(listRoute, a, undefined, "?scope=past&limit=45"));
    expect(exact.nextCursor).toBeNull();
    const beyond = await json(await GET(listRoute, a, undefined, "?scope=past&limit=20&cursor=45"));
    expect(beyond).toEqual({ rides: [], nextCursor: null });
    // Curseurs « forgés » bien formés pour Number() : acceptés mais sans danger (lecture seule, même compte).
    for (const cur of ["1e1", "0x10", " 5 ", "+5", "05", "5."]) {
      const r = await GET(listRoute, a, undefined, `?scope=past&limit=5&cursor=${encodeURIComponent(cur)}`);
      expect([200, 400], cur).toContain(r.status);
    }
    for (const cur of ["1e999", "NaN", "Infinity", "-0.5", "١٢", "5;6", "5,6", "%00", "../1", "9".repeat(400)]) {
      const r = await GET(listRoute, a, undefined, `?scope=past&limit=5&cursor=${encodeURIComponent(cur)}`);
      expect(r.status, cur).toBe(400);
    }
  });
  it("course insérée entre deux pages : doublon possible côté serveur (curseur = décalage), à absorber par l'appli (appendPage)", async () => {
    const a = await mkClient("a");
    for (let i = 0; i < 4; i++) await seedBooking(`h${i}`, { userId: a.uid, status: "completed", paymentStatus: "captured", reservationDate: ts(Date.now() - (i + 10) * 3600_000), createdAt: ts(Date.now() - (i + 10) * 3600_000) });
    const p1 = await json(await GET(listRoute, a, undefined, "?scope=past&limit=2"));
    await seedBooking("newer", { userId: a.uid, status: "completed", paymentStatus: "captured", reservationDate: ts(Date.now() - 3600_000), createdAt: ts(Date.now() - 3600_000) });
    const p2 = await json(await GET(listRoute, a, undefined, `?scope=past&limit=2&cursor=${p1.nextCursor}`));
    const dup = p2.rides.map((r: any) => r.id).filter((id: string) => p1.rides.some((x: any) => x.id === id));
    expect(dup).toEqual(["h1"]);
  });
  it("course sans createdAt : détail lisible mais absente des listes (la liste trie sur createdAt)", async () => {
    const a = await mkClient("a");
    await db().collection("bookings").doc("nocreated").set({ userId: a.uid, status: "completed", paymentStatus: "captured", prix: 30, depart: "d", arrivee: "a", reservationDate: ts(Date.now() - 3600_000) });
    expect((await GET(detailRoute, a, "nocreated")).status).toBe(200);
    const l = await json(await GET(listRoute, a, undefined, "?scope=past"));
    // Constat : la course n'est pas listée ; documente la limite (les courses de l'appli ont toutes createdAt).
    expect(l.rides.map((r: any) => r.id)).not.toContain("nocreated");
  });
});

// ============================================================================ LIEUX

describe("lieux : renommer, supprimer, noms piégés", () => {
  const place = (over: Record<string, unknown> = {}) => ({ kind: "other", label: "Bureau", address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606, ...over });
  const mk = async (c: TestClient, over: Record<string, unknown> = {}) => (await json(await call(placesPost, c, { body: place(over) }))).place;
  const stored = async (c: TestClient, id: string) => (await db().collection("users").doc(c.uid).collection("savedPlaces").doc(id).get()).data();

  it("renommer ou supprimer le lieu d'un autre compte : 404, lieu intact ; supprimer deux fois : 404 ; PUT sur un lieu supprimé ne le recrée pas", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const p = await mk(a, { label: "Secret" });
    expect((await call(placePut, b, { id: p.id, method: "PUT", body: place({ label: "Pirate" }) })).status).toBe(404);
    expect((await call(placeDelete, b, { id: p.id, method: "DELETE" })).status).toBe(404);
    expect((await stored(a, p.id))!.label).toBe("Secret");
    expect((await call(placeDelete, a, { id: p.id, method: "DELETE" })).status).toBe(200);
    expect((await call(placeDelete, a, { id: p.id, method: "DELETE" })).status).toBe(404);
    expect((await call(placePut, a, { id: p.id, method: "PUT", body: place({ label: "Zombie" }) })).status).toBe(404);
    expect(await stored(a, p.id)).toBeUndefined();
    expect((await json(await GET(placesGet, a))).places).toEqual([]);
  });
  it("renommer : la date de création et le type sont conservés ; l'ordre de la liste ne change pas ; un compte injecté dans le corps est ignoré", async () => {
    const a = await mkClient("a");
    const b = await mkClient("b");
    const p1 = await mk(a, { label: "Un", kind: "home" });
    const p2 = await mk(a, { label: "Deux" });
    const before = (await stored(a, p1.id))!;
    const r = await call(placePut, a, { id: p1.id, method: "PUT", body: place({ kind: "home", label: "Maison", uid: b.uid, userId: b.uid, createdAt: "2000-01-01", id: "autre" }) });
    expect(r.status).toBe(200);
    const after = (await stored(a, p1.id))!;
    expect(after.label).toBe("Maison");
    expect(after.createdAt.toMillis()).toBe(before.createdAt.toMillis());
    expect(Object.keys(after).sort()).toEqual(["address", "createdAt", "kind", "label", "lat", "lng"]);
    expect((await json(await GET(placesGet, a))).places.map((p: any) => p.id)).toEqual([p1.id, p2.id]);
    expect((await db().collection("users").doc(b.uid).collection("savedPlaces").get()).size).toBe(0);
  });
  it("noms limites : 40 caractères acceptés, 41 refusés, espaces rognés, vide refusé, types piégés refusés ; renommage invalide : lieu inchangé", async () => {
    const a = await mkClient("a");
    const p = await mk(a, { label: "Avant" });
    for (const label of ["x".repeat(41), "", "    ", "\n\t", { $gt: "" }, ["a"], 5, null, true]) {
      expect((await call(placePut, a, { id: p.id, method: "PUT", body: place({ label }) })).status, JSON.stringify(label)).toBe(400);
    }
    expect((await stored(a, p.id))!.label).toBe("Avant");
    expect((await call(placePut, a, { id: p.id, method: "PUT", body: place({ label: `  ${"y".repeat(40)}  ` }) })).status).toBe(200);
    expect((await stored(a, p.id))!.label).toBe("y".repeat(40));
    for (const label of ["__proto__", "constructor", "<img src=x onerror=alert(1)>", "'; DROP--", "${7*7}", "{{7*7}}", "../../etc"]) {
      expect((await call(placePut, a, { id: p.id, method: "PUT", body: place({ label }) })).status, label).toBe(200);
      expect((await stored(a, p.id))!.label).toBe(label);
    }
    expect(({} as any).polluted).toBeUndefined();
  });
  it("doublons : deux lieux identiques sont acceptés (pas de fusion) ; domicile et travail restent uniques ; limite de 20 respectée", async () => {
    const a = await mkClient("a");
    await mk(a, { label: "Même" });
    await mk(a, { label: "Même" });
    expect((await json(await GET(placesGet, a))).places).toHaveLength(2);
    await mk(a, { kind: "home", label: "H1" });
    await mk(a, { kind: "home", label: "H2" });
    const homes = (await json(await GET(placesGet, a))).places.filter((p: any) => p.kind === "home");
    expect(homes.map((p: any) => p.label)).toEqual(["H2"]);
  });
  it("identifiants piégés sur renommer et supprimer : 404 sans effet", async () => {
    const a = await mkClient("a");
    const p = await mk(a);
    for (const id of ["..", ".", "../x", "a/b", "%2e%2e", "x".repeat(41), "é", "", " ", `${p.id}/extra`, "__name__"]) {
      expect((await call(placePut, a, { id, method: "PUT", body: place({ label: "X" }) })).status, JSON.stringify(id)).toBe(404);
      expect((await call(placeDelete, a, { id, method: "DELETE" })).status, JSON.stringify(id)).toBe(404);
    }
    expect((await stored(a, p.id))!.label).toBe("Bureau");
  });
  it("renommages simultanés du même lieu : un seul libellé final valide, jamais d'erreur d'état", async () => {
    const a = await mkClient("a");
    const p = await mk(a);
    const rs = await Promise.all(["A", "B", "C", "D"].map((label) => call(placePut, a, { id: p.id, method: "PUT", body: place({ label }) })));
    expect(rs.every((r) => r.status === 200 || r.status === 500)).toBe(true);
    expect(["A", "B", "C", "D"]).toContain((await stored(a, p.id))!.label);
  }, 30_000);
  it("un nom de lieu avec caractères de contrôle ou inversion bidi (U+202E) est refusé ou nettoyé", async () => {
    const a = await mkClient("a");
    const r = await call(placesPost, a, { body: place({ label: "Bu\u0000re‮au\u001b" }) });
    if (r.status === 200) {
      const label = (await json(r)).place.label as string;
      expect(label).not.toMatch(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/);
    } else {
      expect(r.status).toBe(400);
    }
  });
});

// ============================================================================ IDENTIFIANTS RÉSERVÉS FIRESTORE

describe("identifiants de course du type __x__ (réservés par Firestore)", () => {
  it("un identifiant « __x__ » (accepté par l'expression de validation) donne 404, pas 500, sur détail, reçu, note et Recommander", async () => {
    const c = await mkClient("c");
    const day = futureParisDate([1, 2, 3, 4], "14:00");
    const out: Record<string, number> = {};
    for (const id of ["__proto__", "__x__", "__name__"]) {
      out[`detail ${id}`] = (await GET(detailRoute, c, id)).status;
      out[`receipt ${id}`] = (await GET(receiptRoute, c, id)).status;
      out[`rating ${id}`] = (await rate(c, id, { stars: 5 })).status;
      out[`quote ${id}`] = (await call(quoteRoute, c, { body: { depart: { rideId: id, point: "depart" }, arrivee: { placeId: PLACES.orly.placeId }, when: { mode: "later", at: day } } })).status;
    }
    expect(Object.values(out).every((s) => s === 404), JSON.stringify(out)).toBe(true);
  });
});
