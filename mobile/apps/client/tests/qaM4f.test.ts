// QA hostile du lot M4f côté appli : lecteurs stricts, invitation Google, double appui, Recommander, lieux, corps sans identifiant de compte.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createClientApi, type FetchImpl } from "../src/api/client";
import { endpoints } from "../src/api/endpoints";
import { ClientApiError } from "../src/api/errors";
import { readPlaceRef, type TripPoint } from "../src/api/types";
import { appendPage, canRate, canReceipt, formatRideDate, pageQuery, parseRidePage, paymentLabel, rideAmountLabel, type HistoryRide } from "../src/ride/history";
import { RATING_IDLE, parseConfigReviewUrl, parseRatingResult, ratingBody, ratingReducer, reviewInvitation, safeReviewUrl, type RatingState } from "../src/ride/rating";
import { parseReceipt, paymentMethodLabel, receiptText } from "../src/ride/receipt";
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
const lone = (s: string) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);

const ITEM = (over: Record<string, unknown> = {}) => ({
  id: "card_pi_1", reservationId: "CMD-1", status: "completed", depart: "A", arrivee: "B", departureAt: "2026-12-18T13:30:00.000Z",
  totalCents: 9600, paymentState: "paid", cancellationFeeCents: null, rated: false, ...over,
});
const RECEIPT = (over: Record<string, unknown> = {}) => ({
  rideId: "card_pi_1", reservationId: "CMD-1", kind: "ride", date: "2026-12-18T13:45:00.000Z", depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Orly",
  amountCents: 9600, currency: "EUR", paymentMethod: { kind: "card", brand: "visa", last4: "4242" }, driverFirstName: "Karim",
  issuer: { name: "Izymoto", address: "25 Rue de Ponthieu, 75008 Paris", email: "contact@izymoto.com" }, ...over,
});

describe("QA M4f : lien d'avis Google", () => {
  it("seuls les liens https « normaux » passent ; schémas dangereux, identifiants, IP, localhost, fragments, caractères invisibles refusés", () => {
    const good = ["https://g.page/r/abc/review", "https://search.google.com/local/writereview?placeid=ChIJabc", "https://g.page:8443/x"];
    for (const u of good) expect(safeReviewUrl(u), u).toBe(u);
    const bad = [
      "http://g.page/x", "javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html;base64,AAAA", "file:///etc/passwd", "intent://x#Intent;end", "tel:+33612345678", "sms:+33612345678",
      "//g.page/x", "g.page/x", "https:g.page/x", "https:/g.page/x", "HTTPS://g.page/x", " https://g.page/x", "https://g.page/x ", "https://g.page/ x", "https://g.page/\nx", "https://g.page/\tx",
      "https://user@g.page/x", "https://user:pw@g.page/x", "https://g.page@evil.com/", "https://evil.com\\@g.page/", "https://g.page/x#frag", "https://g.page/x@y",
      "https://127.0.0.1/x", "https://[::1]/x", "https://localhost/x", "https://intranet/x", "https://g​.page/x", "https://é.fr/x", "https://g.page?x=1",
      `https://g.page/${"a".repeat(300)}`, "", " ", "https://", "https://.", "https://a.b",
    ];
    for (const u of bad) expect(safeReviewUrl(u), JSON.stringify(u)).toBeNull();
    for (const v of [null, undefined, 5, true, {}, [], ["https://g.page/x"], { toString: () => "https://g.page/x" }]) expect(safeReviewUrl(v)).toBeNull();
    expect(safeReviewUrl("https://g.page/" + "a".repeat(285))).not.toBeNull();
    expect(safeReviewUrl("https://g.page/" + "a".repeat(286))).toBeNull();
  });
  it("lien de la configuration : forme libre de l'objet, seul googleReviewUrl compte", () => {
    for (const raw of [null, undefined, [], "https://g.page/x", 5, {}, { googleReviewUrl: "javascript:1" }, { googleReviewUrl: ["https://g.page/x"] }, { googleReview: "https://g.page/x" }]) expect(parseConfigReviewUrl(raw)).toBeNull();
    expect(parseConfigReviewUrl({ googleReviewUrl: "https://g.page/x" })).toBe("https://g.page/x");
  });
  it("réponse de note : lecteur strict (types, bornes, indicateurs « vrais » seulement)", () => {
    const ok = { rated: true, stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/x" };
    expect(parseRatingResult(ok)).toEqual({ stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/x" });
    for (const bad of [null, [], "ok", { ...ok, rated: "true" }, { ...ok, rated: false }, { ...ok, stars: "5" }, { ...ok, stars: 5.5 }, { ...ok, stars: 0 }, { ...ok, stars: 6 }, { ...ok, stars: NaN }, { ...ok, stars: Infinity }, { rated: true }]) {
      expect(() => parseRatingResult(bad), JSON.stringify(bad)).toThrowError(ClientApiError);
    }
    expect(parseRatingResult({ ...ok, suggestGoogleReview: "true" }).suggestGoogleReview).toBe(false);
    expect(parseRatingResult({ ...ok, suggestGoogleReview: 1 }).suggestGoogleReview).toBe(false);
    expect(parseRatingResult({ ...ok, googleReviewUrl: "javascript:alert(1)" }).googleReviewUrl).toBeNull();
    expect(parseRatingResult({ ...ok, googleReviewUrl: "http://g.page/x" }).googleReviewUrl).toBeNull();
  });
  it("invitation : toutes les combinaisons non conformes (note donnée ≠ 5, confirmée ≠ 5, serveur sans invitation, lien douteux) -> aucune invitation", () => {
    const url = "https://g.page/r/x";
    const r = (stars: number, suggest: boolean, u: string | null) => ({ stars, suggestGoogleReview: suggest, googleReviewUrl: u });
    for (const sent of [0, 1, 2, 3, 4, 6, NaN, 4.99]) expect(reviewInvitation(sent, r(5, true, url), url), `sent ${sent}`).toBeNull();
    for (const stars of [1, 2, 3, 4]) expect(reviewInvitation(5, r(stars, true, url), url), `confirmée ${stars}`).toBeNull();
    expect(reviewInvitation(5, r(5, false, url), url)).toBeNull();
    expect(reviewInvitation(5, r(5, false, null), url)).toBeNull();
    expect(reviewInvitation(5, r(5, true, null), null)).toBeNull();
    expect(reviewInvitation(5, r(5, true, url))).toBe(url);
  });
  it.fails("BUG (défense en profondeur) : reviewInvitation ne revalide pas le lien de repli `configUrl` (« javascript: » passerait tel quel à Linking.openURL)", () => {
    expect(reviewInvitation(5, { stars: 5, suggestGoogleReview: true, googleReviewUrl: null }, "javascript:alert(1)")).toBeNull();
  });
});

describe("QA M4f : note, double appui, commentaire", () => {
  const send = (s: RatingState) => ratingReducer(s, { type: "submit" });
  const ok = { stars: 5, suggestGoogleReview: true, googleReviewUrl: "https://g.page/r/x" };
  it("double appui : le deuxième « submit » ne change rien ; « Passer » et nouveau choix refusés pendant l'envoi ; succès tardif ignoré après coup", () => {
    let s = ratingReducer(RATING_IDLE, { type: "pick", stars: 4 });
    s = ratingReducer(s, { type: "comment", text: "ok" });
    const sending = send(s);
    expect(sending.step).toBe("submitting");
    expect(send(sending)).toBe(sending);
    expect(ratingReducer(sending, { type: "pick", stars: 1 })).toBe(sending);
    expect(ratingReducer(sending, { type: "comment", text: "autre" })).toBe(sending);
    expect(ratingReducer(sending, { type: "skip" })).toBe(sending);
    const done = ratingReducer(sending, { type: "success", result: { ...ok, stars: 4 } });
    expect(done.step).toBe("done");
    expect(ratingReducer(done, { type: "success", result: ok })).toBe(done);
    expect(ratingReducer(done, { type: "failure", error: new ClientApiError(500, "x", "") })).toBe(done);
    expect(send(done)).toBe(done);
  });
  it("échec réseau puis nouvel envoi : un seul état « submitting » à la fois, aucune perte de note", () => {
    let s: RatingState = send(ratingReducer(RATING_IDLE, { type: "pick", stars: 2 }));
    s = ratingReducer(s, { type: "failure", error: new ClientApiError(0, "network", "") });
    expect(s).toMatchObject({ step: "idle", stars: 2 });
    expect(send(s).step).toBe("submitting");
  });
  it("note forcée : étoiles hors 1-5 jamais acceptées ni envoyées", () => {
    for (const n of [0, -1, 6, 5.5, NaN, Infinity, 1e9]) {
      expect(ratingReducer(RATING_IDLE, { type: "pick", stars: n })).toBe(RATING_IDLE);
      expect(() => ratingBody(n, "x")).toThrow();
    }
    for (const n of ["5", null, undefined, {}, [5], true]) {
      expect(() => ratingBody(n as never, "")).toThrow();
    }
  });
  it("corps : uniquement { stars, comment? } (aucun identifiant de compte), même avec un commentaire piégé", async () => {
    const evil = `{"stars":1,"userId":"x"}","uid":"autre"`;
    const { fetchImpl, calls } = mockFetch(200, { rated: true, stars: 5, suggestGoogleReview: false, googleReviewUrl: null });
    await api(fetchImpl).rateRide("card_pi_1", 5, evil);
    const body = JSON.parse(calls[0]!.init.body!);
    expect(Object.keys(body).sort()).toEqual(["comment", "stars"]);
    expect(body.comment).toBe(evil);
    expect(calls[0]!.url).toBe(`${BASE}/api/client/rides/card_pi_1/rating`);
    expect(JSON.stringify(calls[0]!.init.headers)).not.toMatch(/uid|userId/i);
  });
  it("identifiants de course piégés : refusés avant tout envoi (note, reçu)", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    for (const id of ["../x", "a/b", "", "a b", "a?x=1", "a#x", "é", "x".repeat(201), "%2e%2e", "a\n"]) {
      await expect(api(fetchImpl).rateRide(id, 5, ""), id).rejects.toThrow();
      await expect(api(fetchImpl).receipt(id), id).rejects.toThrow();
    }
    expect(calls).toHaveLength(0);
  });
  it("réponses d'erreur du serveur : le commentaire n'est jamais perdu (retour à la saisie) et aucun message serveur non borné n'est affiché pour la note", () => {
    let s = send(ratingReducer(ratingReducer(RATING_IDLE, { type: "pick", stars: 3 }), { type: "comment", text: "Texte important" }));
    s = ratingReducer(s, { type: "failure", error: new ClientApiError(429, "rate_limited", "Trop de requêtes.") });
    expect(s).toMatchObject({ step: "idle", stars: 3, comment: "Texte important" });
  });
  it.fails("BUG : ratingBody : le commentaire coupé à 500 ne laisse pas de demi-paire de substitution (JSON invalide côté serveur)", () => {
    const c = ratingBody(4, "a" + "😀".repeat(300)).comment!;
    expect(c.length).toBeLessThanOrEqual(500);
    expect(lone(c)).toBe(false);
  });
  it.fails("BUG : saisie : la coupure à 500 du reducer ne laisse pas de demi-paire de substitution", () => {
    const s = ratingReducer(RATING_IDLE, { type: "comment", text: "a" + "😀".repeat(300) }) as { comment: string };
    expect(lone(s.comment)).toBe(false);
  });
  it("commentaire : espaces, retours à la ligne et caractères invisibles seuls -> omis", () => {
    expect(ratingBody(3, " \n\t ")).toEqual({ stars: 3 });
    expect(ratingBody(3, " ")).toEqual({ stars: 3 });
  });
});

describe("QA M4f : historique (lecteur strict, pagination, doublons)", () => {
  it("page : identifiants forgés ignorés, champs de mauvais type neutralisés, textes bornés, aucune clé inconnue propagée", () => {
    const page = parseRidePage({
      rides: [
        ITEM({ id: "../x" }), ITEM({ id: "" }), ITEM({ id: 5 }), ITEM({ id: "a".repeat(201) }), ITEM({ id: "a b" }),
        ITEM({ id: "ok", uid: "autre", userId: "autre", paymentId: "pi_x", depart: "d".repeat(1000), arrivee: 7 === 7 ? undefined : "", totalCents: 1e12, cancellationFeeCents: -1, departureAt: "9999-99-99", reservationId: "r".repeat(500) }),
      ],
      nextCursor: "20",
    });
    expect(page.rides).toHaveLength(1);
    const r = page.rides[0]!;
    expect(Object.keys(r).sort()).toEqual(["arrivee", "cancellationFeeCents", "depart", "departureAt", "id", "paymentState", "rated", "reservationId", "status", "totalCents"]);
    expect(r.depart).toHaveLength(300);
    expect(r.reservationId).toHaveLength(60);
    expect(r).toMatchObject({ arrivee: "", totalCents: null, cancellationFeeCents: null, departureAt: null });
  });
  it("statuts : tous les statuts du contrat acceptés ; majuscules, espaces, autres types refusés (page entière invalide)", () => {
    for (const s of ["searching", "accepted", "driver_en_route", "driver_arrived", "in_progress", "completed", "cancelled"]) expect(parseRidePage({ rides: [ITEM({ status: s })] }).rides).toHaveLength(1);
    for (const s of ["Completed", " completed", "completed ", "devis", "awaiting_driver", "", null, 5, {}, undefined]) {
      expect(() => parseRidePage({ rides: [ITEM({ status: s })] }), String(s)).toThrowError(ClientApiError);
    }
  });
  it("curseurs forgés : seuls 1 à 6 chiffres sont suivis ; le reste met fin à la liste ; pageQuery refuse tout le reste avant l'envoi", () => {
    for (const c of ["abc", "-1", "1.5", "1e3", "0x10", " 5", "5 ", "+5", "", "١٢", "5\n", "../1", "1234567", "NaN"]) expect(parseRidePage({ rides: [], nextCursor: c }).nextCursor, JSON.stringify(c)).toBeNull();
    for (const c of ["0", "20", "000001", "123456"]) expect(parseRidePage({ rides: [], nextCursor: c }).nextCursor).toBe(c);
    for (const c of ["abc", "-1", "1e3", " 5", "../1", "1234567", ""]) expect(() => pageQuery("past", c), JSON.stringify(c)).toThrow();
    for (const lim of [0, -1, 51, 1.5, NaN, Infinity]) expect(pageQuery("past", null, lim).limit).toBe(20);
  });
  it("fin de liste : une page vide sans curseur ne boucle pas ; la liste affichée reste identique", () => {
    const current = parseRidePage({ rides: [ITEM({ id: "a" })], nextCursor: "1" }).rides;
    const end = parseRidePage({ rides: [], nextCursor: null });
    expect(appendPage(current, end)).toEqual(current);
    expect(end.nextCursor).toBeNull();
  });
  it("doublons entre pages (course insérée entre deux lectures) : la course déjà affichée garde sa place", () => {
    const p1 = parseRidePage({ rides: [ITEM({ id: "a" }), ITEM({ id: "b" })], nextCursor: "2" });
    const p2 = parseRidePage({ rides: [ITEM({ id: "b", status: "cancelled" }), ITEM({ id: "c" })], nextCursor: null });
    const all = appendPage(p1.rides, p2);
    expect(all.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(all[1]!.status).toBe("completed");
  });
  it.fails("BUG : deux courses de même identifiant DANS la même page donnent deux lignes (clé de liste dupliquée)", () => {
    const page = parseRidePage({ rides: [ITEM({ id: "a" }), ITEM({ id: "a" })], nextCursor: null });
    const all: HistoryRide[] = appendPage([], page);
    expect(new Set(all.map((r) => r.id)).size).toBe(all.length);
  });
  it("dates extrêmes ou invalides : jamais d'exception d'affichage", () => {
    for (const d of ["+275760-09-13T00:00:00.000Z", "-271821-04-20T00:00:00.000Z", "0000-01-01T00:00:00Z", "9999-12-31T23:59:59Z", "2026-02-30T10:00:00Z", "", "x", null]) {
      expect(() => formatRideDate(d as never), String(d)).not.toThrow();
    }
  });
  it("actions : l'état « inconnu » n'ouvre ni reçu ni note ; frais négatifs ou nuls jamais de reçu", () => {
    expect(canReceipt({ status: "completed", paymentState: "unknown" })).toBe(false);
    expect(canReceipt({ status: "completed" })).toBe(false);
    expect(canReceipt({ status: "cancelled", cancellationFeeCents: -1000, paymentState: "paid" })).toBe(false);
    expect(canReceipt({ status: "cancelled", cancellationFeeCents: 0, paymentState: "paid" })).toBe(false);
    expect(canReceipt({ status: "cancelled", cancellationFeeCents: 1000, paymentState: "released" })).toBe(false);
    expect(canRate({ status: "completed", rated: undefined, rating: 0 })).toBe(false);
    expect(canRate({ status: "completed", rated: false, rating: 5 })).toBe(false);
  });
  it("libellés : montants et paiements inattendus ne cassent rien", () => {
    expect(rideAmountLabel({ status: "completed", totalCents: null, cancellationFeeCents: null })).toBeNull();
    expect(rideAmountLabel({ status: "cancelled", totalCents: 5000, cancellationFeeCents: 0 })).toBeNull();
    expect(paymentLabel("zzz" as never, "completed")).toBeNull();
  });
});

describe("QA M4f : reçu", () => {
  it("lecteur : montant 0, négatif, flottant, trop grand, texte, absent -> erreur typée ; kind inconnu -> erreur ; identifiant douteux -> erreur", () => {
    for (const amountCents of [0, -1, 1.5, 1_000_001, "9600", null, undefined, NaN, Infinity]) expect(() => parseReceipt(RECEIPT({ amountCents })), String(amountCents)).toThrowError(ClientApiError);
    for (const kind of ["invoice", "", null, 5, "RIDE"]) expect(() => parseReceipt(RECEIPT({ kind }))).toThrowError(ClientApiError);
    for (const rideId of ["../x", "", 5, null, "a b"]) expect(() => parseReceipt(RECEIPT({ rideId }))).toThrowError(ClientApiError);
    for (const bad of [null, [], "x", 5]) expect(() => parseReceipt(bad)).toThrowError(ClientApiError);
  });
  it("lecteur : aucune clé inconnue propagée (uid, Stripe, téléphone, nom de famille) ; carte douteuse neutralisée ; prénom borné", () => {
    const r = parseReceipt(RECEIPT({
      uid: "autre", userId: "autre", paymentId: "pi_secret", phone: "+33611223344", lastName: "Bensalah", plate: "AB-123-CD",
      paymentMethod: { kind: "card", brand: "VISA<script>", last4: "12345", token: "tok_secret", fingerprint: "fp" },
      driverFirstName: "K".repeat(500),
    }));
    expect(Object.keys(r).sort()).toEqual(["amountCents", "arrivee", "date", "depart", "driverFirstName", "issuer", "kind", "paymentMethod", "reservationId", "rideId"]);
    expect(Object.keys(r.paymentMethod).sort()).toEqual(["brand", "kind", "last4"]);
    expect(r.paymentMethod).toEqual({ kind: "card", brand: null, last4: null });
    expect(r.driverFirstName).toHaveLength(60);
    const text = JSON.stringify(r) + receiptText(r);
    for (const leak of ["pi_secret", "+33611223344", "Bensalah", "AB-123-CD", "tok_secret", "autre", "fp"]) expect(text, leak).not.toContain(leak);
    expect(parseReceipt(RECEIPT({ driverFirstName: { x: 1 } })).driverFirstName).toBeNull();
    expect(parseReceipt(RECEIPT({ driverFirstName: "   " })).driverFirstName).toBeNull();
  });
  it("texte de partage : ni lien, ni identifiant de compte ou de paiement, même si l'adresse contient du texte piégé ; mention « pas une facture » toujours là", () => {
    const r = parseReceipt(RECEIPT({ depart: "http://evil.test/?token=abc", arrivee: "javascript:alert(1)", issuer: { name: "Izymoto", address: "25 Rue de Ponthieu", email: "contact@izymoto.com" } }));
    const t = receiptText(r);
    expect(t).toContain("Ce reçu n'est pas une facture.");
    expect(t).toContain("Montant TTC");
    // Les adresses sont celles de la course du compte (texte brut) ; aucune donnée annexe n'est ajoutée.
    expect(t).not.toMatch(/Bearer|jeton|uid|userId|pi_|cus_/);
  });
  it("moyen de paiement : marque inconnue -> « Carte bancaire » ; 4 chiffres seulement", () => {
    expect(paymentMethodLabel({ kind: "card", brand: "marque_inconnue", last4: "4242" })).toBe("Carte bancaire •••• 4242");
    expect(paymentMethodLabel({ kind: "card", brand: null, last4: null })).toBe("Carte bancaire");
    expect(paymentMethodLabel({ kind: "unknown", brand: "visa", last4: "4242" })).toBe("Non précisé");
  });
  it("requête : GET sans corps ni paramètre de compte ; 404 et 409 typés sans fuite", async () => {
    const ok = mockFetch(200, RECEIPT());
    await api(ok.fetchImpl).receipt("card_pi_1");
    expect(ok.calls[0]!.url).toBe(`${BASE}/api/client/rides/card_pi_1/receipt`);
    expect(ok.calls[0]!.init.body).toBeUndefined();
    const nf = mockFetch(404, { error: "Course introuvable.", code: "not_found" });
    await expect(api(nf.fetchImpl).receipt("autre")).rejects.toMatchObject({ status: 404, code: "not_found" });
    const conflict = mockFetch(409, { error: "Le reçu sera disponible une fois le paiement finalisé.", code: "receipt_unavailable" });
    await expect(api(conflict.fetchImpl).receipt("card_pi_1")).rejects.toMatchObject({ status: 409, code: "receipt_unavailable" });
    const garbage = mockFetch(200, { rideId: "card_pi_1" });
    await expect(api(garbage.fetchImpl).receipt("card_pi_1")).rejects.toMatchObject({ code: "invalid_response" });
  });
});

describe("QA M4f : Recommander et lieux", () => {
  const view = (over: Record<string, unknown> = {}) => ({
    id: "card_pi_1", status: "completed" as const, depart: "10 Rue de Rivoli, 75001 Paris", arrivee: "Orly",
    departCoords: { lat: 48.8556, lng: 2.3606 }, arriveeCoords: { lat: 48.7262, lng: 2.3652 }, ...over,
  });
  it("références forgées : un identifiant de course douteux n'atteint jamais le réseau ; clés en trop ignorées par le lecteur", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    for (const id of ["../x", "a/b", "", "x".repeat(201), "é"]) {
      const pts = recommendPoints(view({ id }));
      if (!pts) continue;
      await expect(api(fetchImpl).quote(pts.depart, pts.arrivee, { mode: "now" }), id).rejects.toBeInstanceOf(Error);
    }
    expect(calls).toHaveLength(0);
    expect(readPlaceRef({ rideId: "a", point: "depart", uid: "x" })).toEqual({ rideId: "a", point: "depart" });
    for (const point of ["Depart", "depart ", "__proto__", null, 0]) expect(readPlaceRef({ rideId: "a", point })).toBeUndefined();
  });
  it("course sans coordonnées valides, hors plage, ou adresse vide : pas de Recommander ; aucune coordonnée inventée", () => {
    expect(recommendPoints(view({ departCoords: null }))).toBeNull();
    expect(recommendPoints(view({ depart: "" }))).toBeNull();
    expect(recommendPoints(view({ status: "searching" }))).toBeNull();
    const p = recommendPoints(view())!;
    expect(p.depart).toMatchObject({ lat: 48.8556, lng: 2.3606 });
    expect(JSON.stringify(p.arrivee.ref)).toBe('{"rideId":"card_pi_1","point":"arrivee"}');
  });
  it("double appui sur « Recommander » : chaque appel ne produit que des références, deux devis identiques, aucun montant envoyé", async () => {
    const pts = recommendPoints(view())!;
    const QUOTE = {
      quoteId: "q-1", expiresAt: "2026-12-16T10:10:00.000Z", requiresDevis: false, reason: null,
      price: { totalCents: 7600, currency: "EUR", horsForfait: false, breakdown: [{ code: "base", label: "F", amountCents: 7600 }] },
      route: null, when: { mode: "now", departureAt: "2026-12-16T10:15:00.000Z", immediate: true }, depart: null, arrivee: null, deferredHold: false,
    };
    const { fetchImpl, calls } = mockFetch(200, QUOTE);
    await Promise.all([api(fetchImpl).quote(pts.depart, pts.arrivee, { mode: "now" }), api(fetchImpl).quote(pts.depart, pts.arrivee, { mode: "now" })]);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.init.body).toBe(calls[1]!.init.body);
    expect(calls[0]!.init.body).not.toMatch(/totalCents|prix|price|amount|uid|userId/);
  });
  it("renommer un lieu : identifiants piégés refusés avant l'envoi ; corps sans identifiant de compte", async () => {
    const place = { id: "abc123", kind: "other" as const, label: "Bureau", address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606, createdAt: null };
    const { fetchImpl, calls } = mockFetch(200, { place: { ...place, createdAt: "2026-12-16T10:00:00.000Z" } });
    for (const id of ["../x", "a/b", "", "a b", "é", "a?x=1"]) await expect(api(fetchImpl).renameSavedPlace({ ...place, id } as never, "X"), id).rejects.toThrow();
    expect(calls).toHaveLength(0);
    await api(fetchImpl).renameSavedPlace(place as never, "Nouveau nom");
    const body = JSON.parse(calls[0]!.init.body!);
    expect(Object.keys(body).sort()).toEqual(["address", "kind", "label", "lat", "lng"]);
    expect(calls[0]!.init.method).toBe("PUT");
  });
  it("réponse de renommage inattendue (lieu absent, coordonnées folles) : erreur typée, pas de plantage", async () => {
    const place = { id: "abc123", kind: "other" as const, label: "Bureau", address: "a", lat: 1, lng: 2, createdAt: null };
    for (const raw of [{}, { place: null }, { place: { ...place, lat: 999 } }, { place: "x" }]) {
      await expect(api(mockFetch(200, raw).fetchImpl).renameSavedPlace(place as never, "X"), JSON.stringify(raw)).rejects.toThrow();
    }
  });
});

describe("QA M4f : écrans (lecture du code)", () => {
  const read = (rel: string) => readFileSync(join(__dirname, "..", rel), "utf8");
  const SCREENS = ["app/mes-courses.tsx", "app/detail-course.tsx", "app/recu.tsx", "app/lieux.tsx", "app/proposition.tsx", "src/components/RatingPanel.tsx", "src/ride/useHistory.ts"];
  it("aucun écran n'envoie un identifiant de compte, ne construit un montant ou n'ouvre un lien autre que celui validé de l'avis", () => {
    for (const f of SCREENS) {
      const src = read(f);
      expect(src, f).not.toMatch(/\buserId\b|\bcurrentUser\b|\.uid\b|auth\(\)\.currentUser/);
      expect(src, f).not.toMatch(/openURL\(\s*["'`]/);
    }
    const urls = SCREENS.flatMap((f) => [...read(f).matchAll(/openURL\(([^)]*)\)/g)].map((m) => `${f}: ${m[1]}`));
    // Les seuls liens ouverts : l'avis validé, et les liens du système (appel / plan) déjà revus aux lots précédents.
    for (const u of urls) expect(u).toMatch(/reviewUrl|tel:|maps|safe|Url|url/i);
  });
  it("l'envoi d'une note passe par un garde synchrone (double appui) et le reducer", () => {
    const src = read("src/components/RatingPanel.tsx");
    expect(src).toMatch(/sending\.current/);
    expect(src).toMatch(/disabled=\{state\.stars < 1\}|state\.stars < 1/);
  });
  it("la liste « Mes courses » ne charge la page suivante que s'il existe un curseur et jamais deux fois en parallèle", () => {
    const src = read("src/ride/useHistory.ts");
    expect(src).toMatch(/if \(!cursor \|\| busyMore\.current\) return/);
  });
});
