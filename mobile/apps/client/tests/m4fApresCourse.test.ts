// Lot M4f : note et avis Google, Mes courses (pages), reçu, Recommander, Lieux (renommer).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createClientApi, type FetchImpl } from "../src/api/client";
import { endpoints } from "../src/api/endpoints";
import { ClientApiError } from "../src/api/errors";
import { readPlaceRef, type TripPoint } from "../src/api/types";
import {
  appendPage,
  canCancelUpcoming,
  canRate,
  canReceipt,
  canRecommend,
  formatRideDate,
  pageQuery,
  paymentLabel,
  parseRidePage,
  rideAmountLabel,
  statusLabel,
  type HistoryRide,
} from "../src/ride/history";
import { MAX_COMMENT, RATING_IDLE, parseConfigReviewUrl, parseRatingResult, ratingBody, ratingReducer, reviewInvitation, safeReviewUrl, type RatingState } from "../src/ride/rating";
import { parseReceipt, paymentMethodLabel, receiptText, receiptTitle } from "../src/ride/receipt";
import { parseRide } from "../src/ride/ride";
import { addRecent, parseRecents } from "../src/trip/recents";
import { recommendPoints } from "../src/trip/recommend";

const BASE = "https://staging.example.test";
function mockFetch(status: number, body: unknown) {
  const calls: { url: string; init: Parameters<FetchImpl>[1] }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: () => null } };
  };
  return { fetchImpl, calls };
}
const api = (f: FetchImpl) => endpoints(createClientApi({ baseUrl: BASE, getToken: async () => "jeton-firebase", fetchImpl: f }));

const ITEM = (over: Record<string, unknown> = {}) => ({
  id: "card_pi_1", reservationId: "CMD-1", status: "completed", depart: "10 Rue de Rivoli", arrivee: "Orly", departureAt: "2026-12-18T13:30:00.000Z",
  totalCents: 9600, paymentState: "paid", cancellationFeeCents: null, rated: false, ...over,
});

describe("Mes courses : lecteur de page strict et pagination", () => {
  it("page valide ; identifiant douteux ignoré ; champs inattendus neutralisés", () => {
    const page = parseRidePage({ rides: [ITEM(), ITEM({ id: "../x" }), ITEM({ id: "b", paymentState: "zzz", totalCents: -5, departureAt: "pas une date", rated: "oui" })], nextCursor: "20" });
    expect(page.rides.map((r) => r.id)).toEqual(["card_pi_1", "b"]);
    expect(page.rides[1]).toMatchObject({ paymentState: "unknown", totalCents: null, departureAt: null, rated: false });
    expect(page.nextCursor).toBe("20");
  });
  it("statut inconnu ou forme invalide : erreur typée ; curseur douteux : fin de liste", () => {
    expect(() => parseRidePage({ rides: [ITEM({ status: "zzz" })] })).toThrowError(ClientApiError);
    for (const raw of [null, [], {}, { rides: "x" }, { rides: [null] }]) expect(() => parseRidePage(raw)).toThrowError(ClientApiError);
    for (const c of ["abc", "-1", "1.5", "9999999", "1; DROP", 7, null]) expect(parseRidePage({ rides: [], nextCursor: c }).nextCursor).toBeNull();
  });
  it("appendPage : sans doublon, l'ordre déjà affiché est conservé", () => {
    const a = parseRidePage({ rides: [ITEM({ id: "a" }), ITEM({ id: "b" })], nextCursor: "2" });
    const b = parseRidePage({ rides: [ITEM({ id: "b", status: "cancelled" }), ITEM({ id: "c" })], nextCursor: null });
    const all = appendPage(a.rides, b);
    expect(all.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(all[1]!.status).toBe("completed");
  });
  it("pageQuery : onglet et curseur validés avant l'envoi", () => {
    expect(pageQuery("past", null)).toEqual({ scope: "past", limit: 20 });
    expect(pageQuery("upcoming", "40", 10)).toEqual({ scope: "upcoming", limit: 10, cursor: "40" });
    expect(pageQuery("past", null, 500).limit).toBe(20);
    expect(() => pageQuery("tout" as never, null)).toThrow();
    expect(() => pageQuery("past", "../x")).toThrow();
  });
  it("requête : GET avec Bearer, scope/limit/cursor, aucun identifiant de compte", async () => {
    const { fetchImpl, calls } = mockFetch(200, { rides: [ITEM()], nextCursor: "20" });
    const page = await api(fetchImpl).ridesPage("past", "20");
    expect(page.nextCursor).toBe("20");
    const c = calls[0]!;
    expect(c.init.method).toBe("GET");
    expect(c.init.headers.Authorization).toBe("Bearer jeton-firebase");
    expect(c.url).toBe(`${BASE}/api/client/rides?scope=past&limit=20&cursor=20`);
    expect(c.init.body).toBeUndefined();
    await expect(api(fetchImpl).ridesPage("past", "../x")).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
  it("libellés : date de Paris, statut, montant (frais d'annulation), paiement", () => {
    expect(formatRideDate("2026-12-18T13:30:00.000Z")).toBe("vendredi 18 déc. · 14 h 30");
    expect(formatRideDate("2026-07-18T12:30:00.000Z")).toMatch(/14 h 30$/);
    expect(formatRideDate(null)).toBe("Date inconnue");
    expect(formatRideDate("n'importe quoi")).toBe("Date inconnue");
    expect(statusLabel("cancelled")).toBe("Annulée");
    expect(rideAmountLabel({ status: "completed", totalCents: 9600, cancellationFeeCents: null })).toBe("96,00\u00a0€");
    expect(rideAmountLabel({ status: "cancelled", totalCents: 9600, cancellationFeeCents: 1000 })).toBe("Frais 10,00\u00a0€");
    expect(rideAmountLabel({ status: "cancelled", totalCents: 9600, cancellationFeeCents: null })).toBeNull();
    expect(paymentLabel("paid", "completed")).toBe("Payée");
    expect(paymentLabel("released", "cancelled")).toBe("Aucune somme débitée");
    expect(paymentLabel("unknown", "completed")).toBeNull();
    expect(paymentLabel(undefined, "completed")).toBeNull();
  });
  it("actions : Noter, Reçu, Recommander, Annuler selon l'état (indices d'affichage)", () => {
    expect(canRate({ status: "completed", rated: false })).toBe(true);
    expect(canRate({ status: "completed", rated: true })).toBe(false);
    expect(canRate({ status: "completed", rating: 4 })).toBe(false);
    expect(canRate({ status: "cancelled", rated: false })).toBe(false);
    expect(canRate({ status: "in_progress" })).toBe(false);
    expect(canReceipt({ status: "completed", paymentState: "paid" })).toBe(true);
    expect(canReceipt({ status: "completed", paymentState: "authorized" })).toBe(false);
    expect(canReceipt({ status: "cancelled", cancellation: { feeCents: 1000, paymentOutcome: "captured" } })).toBe(true);
    expect(canReceipt({ status: "cancelled", cancellation: { feeCents: 1000, paymentOutcome: "failed" } })).toBe(false);
    expect(canReceipt({ status: "cancelled", cancellation: { feeCents: 0, paymentOutcome: "released" } })).toBe(false);
    expect(canReceipt({ status: "cancelled", cancellation: null })).toBe(false);
    expect(canReceipt({ status: "searching" })).toBe(false);
    expect(["completed", "cancelled", "searching", "in_progress"].map((s) => canRecommend(s as never))).toEqual([true, true, false, false]);
    expect(["searching", "accepted", "driver_en_route", "driver_arrived", "in_progress", "completed", "cancelled"].map((s) => canCancelUpcoming(s as never))).toEqual([true, true, true, true, false, false, false]);
  });
});

describe("lecteur de course : paiement et note", () => {
  const RAW = (over: Record<string, unknown> = {}) => ({
    ride: { id: "card_pi_1", reservationId: "CMD-1", status: "completed", depart: "A", arrivee: "B", departureAt: null, totalCents: 9600, capturedCents: 9600, cancellation: null, ...over },
    driver: null, tracking: null, shareActive: false,
  });
  it("paymentState connu conservé, inconnu neutralisé ; note 1 à 5 sinon null", () => {
    expect(parseRide(RAW({ paymentState: "paid", rating: { stars: 4 } }))).toMatchObject({ paymentState: "paid", rating: 4 });
    expect(parseRide(RAW({ paymentState: "hack" })).paymentState).toBe("unknown");
    for (const rating of [null, { stars: 0 }, { stars: 6 }, { stars: "5" }, { stars: 4.5 }, "5"]) {
      if (typeof rating === "string") expect(() => parseRide(RAW({ rating }))).toThrow();
      else expect(parseRide(RAW({ rating })).rating).toBeNull();
    }
  });
});

describe("note et avis Google", () => {
  it("lien d'avis : https seulement, sans identifiants, espace ni fragment", () => {
    expect(safeReviewUrl("https://g.page/r/Cabc/review")).toBe("https://g.page/r/Cabc/review");
    for (const bad of [null, undefined, 5, "", "http://g.page/r/x", "javascript:alert(1)", "https://u:p@g.page/x", "https://g.page/x#f", "https://g.page/ x", "//g.page/x", "https://localhost/x", `https://g.page/${"a".repeat(300)}`, "intent://x#Intent;end"]) {
      expect(safeReviewUrl(bad), String(bad)).toBeNull();
    }
    expect(parseConfigReviewUrl({ googleReviewUrl: "https://g.page/r/Cabc/review" })).toBe("https://g.page/r/Cabc/review");
    expect(parseConfigReviewUrl({ googleReviewUrl: null })).toBeNull();
    expect(parseConfigReviewUrl({})).toBeNull();
    expect(parseConfigReviewUrl(null)).toBeNull();
  });
  it("réponse du serveur : lecteur strict", () => {
    expect(parseRatingResult({ rated: true, stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/r/Cabc/review" })).toEqual({ stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/r/Cabc/review" });
    expect(parseRatingResult({ rated: true, stars: 4, suggestGoogleReview: false, googleReviewUrl: null }).googleReviewUrl).toBeNull();
    expect(parseRatingResult({ rated: true, stars: 5, suggestGoogleReview: true, googleReviewUrl: "http://evil.test" }).googleReviewUrl).toBeNull();
    for (const raw of [null, {}, { rated: false, stars: 5 }, { rated: true, stars: 0 }, { rated: true, stars: 9 }, { rated: true, stars: "5" }, { rated: true, stars: 2.5 }]) {
      expect(() => parseRatingResult(raw)).toThrowError(ClientApiError);
    }
  });
  it("invitation : seulement à 5 étoiles envoyées ET confirmées ET lien valide ; jamais en dessous", () => {
    const ok = { stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/r/Cabc/review" };
    expect(reviewInvitation(5, ok)).toBe("https://g.page/r/Cabc/review");
    expect(reviewInvitation(5, { ...ok, googleReviewUrl: null }, "https://g.page/r/Cfallback/review")).toBe("https://g.page/r/Cfallback/review");
    expect(reviewInvitation(5, { ...ok, googleReviewUrl: null })).toBeNull();
    expect(reviewInvitation(5, { ...ok, suggestGoogleReview: false })).toBeNull();
    for (const n of [1, 2, 3, 4]) {
      expect(reviewInvitation(n, { ...ok, stars: n })).toBeNull();
      expect(reviewInvitation(n, ok)).toBeNull(); // un serveur qui inviterait à tort ne suffit pas
      expect(reviewInvitation(5, { ...ok, stars: n })).toBeNull();
    }
  });
  it("corps de la requête : étoiles entières, commentaire rogné et borné, omis si vide", () => {
    expect(ratingBody(5, "")).toEqual({ stars: 5 });
    expect(ratingBody(3, "   ")).toEqual({ stars: 3 });
    expect(ratingBody(4, "  Parfait  ")).toEqual({ stars: 4, comment: "Parfait" });
    expect(ratingBody(4, "x".repeat(900)).comment).toHaveLength(MAX_COMMENT);
    for (const n of [0, 6, 2.5, NaN]) expect(() => ratingBody(n, "")).toThrow();
  });
  it("requête de note : POST sur la course, corps = étoiles et commentaire seulement, Bearer, id validé", async () => {
    const { fetchImpl, calls } = mockFetch(200, { rated: true, stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/r/Cabc/review" });
    const r = await api(fetchImpl).rateRide("card_pi_1", 5, "Super");
    expect(r.stars).toBe(5);
    expect(calls[0]!.url).toBe(`${BASE}/api/client/rides/card_pi_1/rating`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.headers.Authorization).toBe("Bearer jeton-firebase");
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({ stars: 5, comment: "Super" });
    await expect(api(fetchImpl).rateRide("../x", 5, "")).rejects.toThrow();
    await expect(api(fetchImpl).rateRide("a", 0, "")).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
  it("lien d'avis de la configuration : GET /api/client/config, https seulement", async () => {
    const good = mockFetch(200, { googleReviewUrl: "https://g.page/r/Cabc/review", savedPlacesMax: 20 });
    expect(await api(good.fetchImpl).googleReviewUrl()).toBe("https://g.page/r/Cabc/review");
    expect(good.calls[0]!.url).toBe(`${BASE}/api/client/config`);
    expect(await api(mockFetch(200, { googleReviewUrl: "http://g.page/x" }).fetchImpl).googleReviewUrl()).toBeNull();
  });

  const send = (s: RatingState) => ratingReducer(s, { type: "submit" });
  const ok5 = { stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/r/Cabc/review" };
  it("flux : pas d'envoi sans étoile ; un seul envoi à la fois ; 5 étoiles -> invitation ; 4 -> merci seul", () => {
    expect(send(RATING_IDLE)).toBe(RATING_IDLE);
    let s: RatingState = ratingReducer(RATING_IDLE, { type: "pick", stars: 5 });
    s = ratingReducer(s, { type: "comment", text: "Top" });
    s = send(s);
    expect(s).toEqual({ step: "submitting", stars: 5, comment: "Top" });
    expect(send(s)).toBe(s);
    expect(ratingReducer(s, { type: "pick", stars: 1 })).toBe(s);
    expect(ratingReducer(s, { type: "skip" })).toBe(s);
    expect(ratingReducer(s, { type: "success", result: ok5 })).toEqual({ step: "done", stars: 5, reviewUrl: "https://g.page/r/Cabc/review", already: false });
    const four = send(ratingReducer(RATING_IDLE, { type: "pick", stars: 4 }));
    expect(ratingReducer(four, { type: "success", result: { ...ok5, stars: 4 } })).toMatchObject({ step: "done", reviewUrl: null });
    expect(ratingReducer(four, { type: "success", result: ok5 })).toMatchObject({ reviewUrl: null });
  });
  it("sans lien du serveur : repli sur la configuration ; sans configuration : pas d'invitation", () => {
    const s = send(ratingReducer(RATING_IDLE, { type: "pick", stars: 5 }));
    const r = { ...ok5, googleReviewUrl: null };
    expect(ratingReducer(s, { type: "success", result: r, configUrl: "https://g.page/r/Cfallback/review" })).toMatchObject({ reviewUrl: "https://g.page/r/Cfallback/review" });
    expect(ratingReducer(s, { type: "success", result: r, configUrl: null })).toMatchObject({ reviewUrl: null });
  });
  it("échec : retour à la saisie avec message, note et commentaire conservés ; « déjà notée » termine sans invitation", () => {
    let s = send(ratingReducer(ratingReducer(RATING_IDLE, { type: "pick", stars: 3 }), { type: "comment", text: "Bof" }));
    const failed = ratingReducer(s, { type: "failure", error: new ClientApiError(0, "network", "") });
    expect(failed).toMatchObject({ step: "idle", stars: 3, comment: "Bof" });
    expect((failed as { message: string }).message).toMatch(/Connexion impossible/);
    expect(ratingReducer(s, { type: "failure", error: new ClientApiError(409, "not_completed", "") })).toMatchObject({ step: "idle", message: "Vous pourrez noter la course une fois terminée." });
    expect(ratingReducer(s, { type: "failure", error: new ClientApiError(409, "already_rated", "") })).toEqual({ step: "done", stars: 3, reviewUrl: null, already: true });
    // Une réponse tardive hors envoi est ignorée.
    expect(ratingReducer(RATING_IDLE, { type: "success", result: ok5 })).toBe(RATING_IDLE);
    expect(ratingReducer(RATING_IDLE, { type: "failure", error: new Error("x") })).toBe(RATING_IDLE);
    s = ratingReducer(RATING_IDLE, { type: "skip" });
    expect(s).toEqual({ step: "skipped" });
  });
  it("saisie : étoiles bornées à 1-5, commentaire borné à 500", () => {
    for (const n of [0, 6, 2.5, -1]) expect(ratingReducer(RATING_IDLE, { type: "pick", stars: n })).toBe(RATING_IDLE);
    const s = ratingReducer(RATING_IDLE, { type: "comment", text: "y".repeat(700) });
    expect((s as { comment: string }).comment).toHaveLength(MAX_COMMENT);
  });
});

const RECEIPT = (over: Record<string, unknown> = {}) => ({
  rideId: "card_pi_1", reservationId: "CMD-1", kind: "ride", date: "2026-12-18T13:45:00.000Z", depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Orly",
  amountCents: 9600, currency: "EUR", paymentMethod: { kind: "card", brand: "visa", last4: "4242" }, driverFirstName: "Karim",
  issuer: { name: "Izymoto", address: "25 Rue de Ponthieu, 75008 Paris", email: "contact@izymoto.com" }, ...over,
});

describe("reçu (pas une facture)", () => {
  it("lecteur : champs du serveur, moyen de paiement, mentions", () => {
    const r = parseReceipt(RECEIPT());
    expect(r).toMatchObject({ rideId: "card_pi_1", kind: "ride", amountCents: 9600, driverFirstName: "Karim", paymentMethod: { kind: "card", brand: "visa", last4: "4242" } });
    expect(r.issuer).toEqual({ name: "Izymoto", address: "25 Rue de Ponthieu, 75008 Paris", email: "contact@izymoto.com" });
  });
  it("lecteur strict : montant nul, identifiant douteux, type inconnu -> erreur ; carte douteuse neutralisée", () => {
    for (const over of [{ amountCents: 0 }, { amountCents: -1 }, { amountCents: "96" }, { rideId: "../x" }, { kind: "facture" }]) expect(() => parseReceipt(RECEIPT(over))).toThrowError(ClientApiError);
    expect(() => parseReceipt(null)).toThrow();
    const r = parseReceipt(RECEIPT({ paymentMethod: { kind: "bitcoin", brand: "<b>", last4: "12345" }, driverFirstName: "  " }));
    expect(r.paymentMethod).toEqual({ kind: "unknown", brand: null, last4: null });
    expect(r.driverFirstName).toBeNull();
  });
  it("libellés du moyen de paiement et titre", () => {
    expect(paymentMethodLabel({ kind: "card", brand: "visa", last4: "4242" })).toBe("Visa •••• 4242");
    expect(paymentMethodLabel({ kind: "card", brand: "cartes_bancaires", last4: null })).toBe("Carte Bancaire");
    expect(paymentMethodLabel({ kind: "card", brand: "inconnue", last4: "1111" })).toBe("Carte bancaire •••• 1111");
    expect(paymentMethodLabel({ kind: "card", brand: null, last4: null })).toBe("Carte bancaire");
    expect(paymentMethodLabel({ kind: "wallet", brand: null, last4: null })).toBe("Portefeuille Izymoto");
    expect(paymentMethodLabel({ kind: "company", brand: null, last4: null })).toBe("Payé par votre entreprise");
    expect(paymentMethodLabel({ kind: "unknown", brand: null, last4: null })).toBe("Non précisé");
    expect(receiptTitle({ kind: "cancellation_fee" })).toBe("Reçu de frais d'annulation");
  });
  it("texte de partage : trajet, montant TTC, paiement, mentions, « pas une facture » ; ni jeton ni identifiant de paiement", () => {
    const text = receiptText(parseReceipt(RECEIPT()));
    for (const part of ["Reçu de course Izymoto", "Course CMD-1", "vendredi 18 déc. · 14 h 45", "Départ : 10 Rue de Rivoli, 75001 Paris", "Arrivée : Orly", "Montant TTC : 96,00\u00a0€", "Visa •••• 4242", "25 Rue de Ponthieu, 75008 Paris", "contact@izymoto.com", "Ce reçu n'est pas une facture."]) {
      expect(text).toContain(part);
    }
    expect(text).not.toMatch(/pi_|http|Bearer|card_pi/);
  });
  it("requête : GET du reçu de SA course, Bearer, identifiant validé, pas de corps", async () => {
    const { fetchImpl, calls } = mockFetch(200, RECEIPT());
    const r = await api(fetchImpl).receipt("card_pi_1");
    expect(r.amountCents).toBe(9600);
    expect(calls[0]!.url).toBe(`${BASE}/api/client/rides/card_pi_1/receipt`);
    expect(calls[0]!.init.method).toBe("GET");
    expect(calls[0]!.init.headers.Authorization).toBe("Bearer jeton-firebase");
    await expect(api(fetchImpl).receipt("../../x")).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
  it("course sans reçu (409) : erreur typée de l'API, message du serveur borné", async () => {
    const f = mockFetch(409, { error: "Le reçu sera disponible une fois le paiement finalisé.", code: "receipt_unavailable" });
    await expect(api(f.fetchImpl).receipt("a")).rejects.toMatchObject({ status: 409, code: "receipt_unavailable" });
  });
});

describe("Recommander", () => {
  const view = (over: Record<string, unknown> = {}) => ({
    id: "card_pi_1", status: "completed" as const, depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Orly",
    departCoords: { lat: 48.8556, lng: 2.3606 }, arriveeCoords: { lat: 48.7262, lng: 2.3652 }, ...over,
  });
  it("références { rideId, point } : jamais d'adresse ni de coordonnées envoyées au devis", async () => {
    const pts = recommendPoints(view())!;
    expect(pts.depart.ref).toEqual({ rideId: "card_pi_1", point: "depart" });
    expect(pts.arrivee.ref).toEqual({ rideId: "card_pi_1", point: "arrivee" });
    const QUOTE = {
      quoteId: "q-1", expiresAt: "2026-12-16T10:10:00.000Z", requiresDevis: false, reason: null,
      price: { totalCents: 7600, currency: "EUR", horsForfait: false, breakdown: [{ code: "base", label: "F", amountCents: 7600 }] },
      route: null, when: { mode: "now", departureAt: "2026-12-16T10:15:00.000Z", immediate: true }, depart: null, arrivee: null, deferredHold: false,
    };
    const { fetchImpl, calls } = mockFetch(200, QUOTE);
    await api(fetchImpl).quote(pts.depart, pts.arrivee, { mode: "now" });
    const body = JSON.parse(calls[0]!.init.body!);
    expect(body.depart).toEqual({ rideId: "card_pi_1", point: "depart" });
    expect(body.arrivee).toEqual({ rideId: "card_pi_1", point: "arrivee" });
    const raw = calls[0]!.init.body!;
    expect(raw).not.toMatch(/Rivoli|Orly|48\.85|lat|lng|address/);
  });
  it("seulement pour une course passée avec ses deux points", () => {
    expect(recommendPoints(view({ status: "cancelled" }))).not.toBeNull();
    for (const status of ["searching", "accepted", "driver_en_route", "in_progress"]) expect(recommendPoints(view({ status }))).toBeNull();
    expect(recommendPoints(view({ departCoords: null }))).toBeNull();
    expect(recommendPoints(view({ arriveeCoords: null }))).toBeNull();
    expect(recommendPoints(view({ depart: "" }))).toBeNull();
  });
  it("readPlaceRef : forme { rideId, point } stricte", () => {
    expect(readPlaceRef({ rideId: "card_pi_1", point: "depart" })).toEqual({ rideId: "card_pi_1", point: "depart" });
    for (const bad of [{ rideId: "card_pi_1" }, { rideId: "card_pi_1", point: "autre" }, { rideId: "../x", point: "depart" }, { rideId: 5, point: "depart" }, { rideId: "", point: "arrivee" }]) {
      expect(readPlaceRef(bad)).toBeUndefined();
    }
  });
  it("jamais conservée dans les dernières adresses (ni écrite, ni relue)", () => {
    const p = recommendPoints(view())!.depart;
    expect(addRecent([], p)[0]!.ref).toBeUndefined();
    const raw = JSON.stringify([{ address: p.address, lat: p.lat, lng: p.lng, ref: { rideId: "card_pi_1", point: "depart" } }]);
    expect(parseRecents(raw)[0]!.ref).toBeUndefined();
  });
  it("devis sans référence valide refusé côté appli avant l'envoi", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    const p: TripPoint = { address: "a", lat: 1, lng: 2, ref: { rideId: "x", point: "depart" } };
    await expect(api(fetchImpl).quote({ address: "a", lat: 1, lng: 2 }, p, { mode: "now" })).rejects.toMatchObject({ code: "invalid_address" });
    expect(calls).toHaveLength(0);
  });
});

describe("Lieux : renommer", () => {
  const PLACE = { id: "abc123", kind: "other" as const, label: "Bureau", address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606 };
  it("PUT sur le lieu, mêmes champs que le serveur a donnés, Bearer, aucun identifiant de compte", async () => {
    const { fetchImpl, calls } = mockFetch(200, { place: { ...PLACE, label: "Maman" } });
    const out = await api(fetchImpl).renameSavedPlace(PLACE, "Maman");
    expect(out.label).toBe("Maman");
    expect(calls[0]!.url).toBe(`${BASE}/api/client/saved-places/abc123`);
    expect(calls[0]!.init.method).toBe("PUT");
    expect(calls[0]!.init.headers.Authorization).toBe("Bearer jeton-firebase");
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({ kind: "other", label: "Maman", address: PLACE.address, lat: PLACE.lat, lng: PLACE.lng });
    await expect(api(fetchImpl).renameSavedPlace({ ...PLACE, id: "../x" }, "A")).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});

describe("écrans (lecture du code)", () => {
  const read = (...p: string[]) => readFileSync(join(__dirname, "..", ...p), "utf8");
  it("l'ouverture de l'annulation depuis Mes courses n'annule rien : aperçu seulement, la confirmation reste nécessaire", () => {
    const course = read("app", "course.tsx");
    expect(course).toMatch(/openCancelPanel && view && showsCancel\(view\.status\)/);
    // L'effet n'appelle que openCancel (aperçu), jamais cancelRide / confirmCancel.
    const effect = /autoOpened\.current = true;\s*openCancel\(\);/.exec(course);
    expect(effect).not.toBeNull();
  });
  it("aucun écran M4f n'envoie d'identifiant de compte ni n'ouvre d'autre lien que l'avis fourni par le serveur", () => {
    const files = ["app/mes-courses.tsx", "app/detail-course.tsx", "app/recu.tsx", "src/components/RatingPanel.tsx", "src/ride/history.ts", "src/ride/rating.ts", "src/ride/receipt.ts"];
    for (const f of files) {
      const src = read(...f.split("/"));
      expect(src, f).not.toMatch(/\buid\b|userId|currentUser/);
      expect(src, f).not.toMatch(/https?:\/\/(?!g\.page)/);
    }
    const panel = read("src/components/RatingPanel.tsx");
    expect([...panel.matchAll(/Linking\.openURL\(([^)]*)\)/g)].map((m) => m[1])).toEqual(["state.reviewUrl as string"]);
  });
});

describe("M4f aller-retour 1 : hôtes d'avis, texte", () => {
  it("hôtes Google seulement, sans port ; le lien de repli est revalidé", () => {
    expect(safeReviewUrl("https://maps.app.goo.gl/abc")).toBe("https://maps.app.goo.gl/abc");
    for (const bad of ["https://evil.example/x", "https://g.page:99999/x", "https://g.page.evil.example/x"]) expect(safeReviewUrl(bad), bad).toBeNull();
    expect(reviewInvitation(5, { stars: 5, suggestGoogleReview: true, googleReviewUrl: null }, "javascript:alert(1)")).toBeNull();
  });
  it("commentaire : caractères de contrôle et bidi retirés, jamais de demi-paire de substitution", () => {
    expect(ratingBody(4, "ok\u0000\u0007\u001b[31m\u202eevil\u2066").comment).toBe("ok[31mevil");
    const c = ratingBody(4, "a" + "😀".repeat(300)).comment!;
    expect(c.length).toBeLessThanOrEqual(500);
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(c)).toBe(false);
  });
  it("historique : pas de doublon dans une page", () => {
    const page = parseRidePage({ rides: [ITEM({ id: "a" }), ITEM({ id: "a" })], nextCursor: null });
    expect(appendPage([], page).map((r) => r.id)).toEqual(["a"]);
  });
});
