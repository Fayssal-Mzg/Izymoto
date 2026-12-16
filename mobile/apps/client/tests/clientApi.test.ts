import { afterEach, describe, expect, it, vi } from "vitest";
import { createClientApi, type FetchImpl } from "../src/api/client";
import { ClientApiError, describeApiError, isStaleQuoteError } from "../src/api/errors";
import { endpoints } from "../src/api/endpoints";
import { parseOrderStarted, parseQuote } from "../src/api/types";

const BASE = "https://staging.example.test";

function mockFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: { url: string; init: Parameters<FetchImpl>[1] }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: (n) => headers[n] ?? null } };
  };
  return { fetchImpl, calls };
}
const api = (fetchImpl: FetchImpl, timeoutMs?: number) => createClientApi({ baseUrl: BASE, getToken: async () => "jeton-firebase", fetchImpl, timeoutMs });

const POINT = { address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606, ref: { placeId: "ChIJ1" } };
const QUOTE = {
  quoteId: "q-1",
  expiresAt: "2026-12-16T10:10:00.000Z",
  requiresDevis: false,
  reason: null,
  price: { totalCents: 7600, currency: "EUR", horsForfait: false, breakdown: [{ code: "base", label: "Forfait", amountCents: 7600 }] },
  route: { distanceMeters: 17850, durationSeconds: 1380, polyline: "abc" },
  when: { mode: "now", departureAt: "2026-12-16T10:15:00.000Z", immediate: true },
  depart: POINT,
  arrivee: POINT,
  deferredHold: false,
};

afterEach(() => vi.useRealTimers());

describe("client API : requêtes", () => {
  it("jeton Bearer, JSON, base configurée, aucun identifiant de compte", async () => {
    const { fetchImpl, calls } = mockFetch(200, { suggestions: [] });
    await endpoints(api(fetchImpl)).autocomplete("12 rue de riv", "tok-session-0123456789abcd", { lat: 48.85, lng: 2.35 });
    const call = calls[0]!;
    expect(call.url).toBe(`${BASE}/api/client/places/autocomplete`);
    expect(call.init.method).toBe("POST");
    expect(call.init.headers.Authorization).toBe("Bearer jeton-firebase");
    expect(call.init.headers["Content-Type"]).toBe("application/json");
    const body = JSON.parse(call.init.body!);
    expect(Object.keys(body).sort()).toEqual(["input", "near", "sessionToken"]);
    expect(call.init.body).not.toMatch(/uid|userId|companyId|driverId/i);
  });
  it("GET sans corps", async () => {
    const { fetchImpl, calls } = mockFetch(200, { places: [] });
    await endpoints(api(fetchImpl)).savedPlaces();
    expect(calls[0]!.init.method).toBe("GET");
    expect(calls[0]!.init.body).toBeUndefined();
    expect(calls[0]!.init.headers["Content-Type"]).toBeUndefined();
  });
  it("devis : seuls adresse et coordonnées partent, « maintenant » ou heure de Paris", async () => {
    const { fetchImpl, calls } = mockFetch(200, QUOTE);
    await endpoints(api(fetchImpl)).quote({ ...POINT, name: "Ma position" }, POINT, { mode: "later", at: "2026-12-20T14:30" });
    const body = JSON.parse(calls[0]!.init.body!);
    expect(body.depart).toEqual({ placeId: "ChIJ1" });
    expect(body.when).toEqual({ mode: "later", at: "2026-12-20T14:30" });
    expect(body.service).toBe("transfer");
    expect(body).not.toHaveProperty("price");
  });
  it("commande : devis, prix affiché, option ; jamais de montant calculé par l'appli", async () => {
    const { fetchImpl, calls } = mockFetch(200, { orderId: "o-1", intentType: "payment", clientSecret: "pi_secret", ephemeralKeySecret: "ek", customerId: "cus", totalCents: 7600, holdScheduledFor: null });
    const order = await endpoints(api(fetchImpl)).order({ quoteId: "q-1", expectedTotalCents: 7600, luggage: 2, note: "Interphone 3B" });
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({ quoteId: "q-1", expectedTotalCents: 7600, luggage: 2, note: "Interphone 3B" });
    // M4d : les paramètres de la PaymentSheet sont lus (en mémoire seulement), aucun autre champ n'est ajouté.
    expect(order.payment).toEqual({ clientSecret: "pi_secret", customerId: "cus", ephemeralKeySecret: "ek" });
  });
  it("chemin hors /api/client refusé, identifiant de lieu suspect refusé", async () => {
    const { fetchImpl } = mockFetch(200, {});
    await expect(api(fetchImpl).request("GET", "/api/admin/x")).rejects.toThrow(/Chemin/);
    await expect(endpoints(api(fetchImpl)).deleteSavedPlace("../x")).rejects.toThrow();
  });
  it("sans jeton : unauthenticated, aucun appel réseau", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    const noToken = createClientApi({ baseUrl: BASE, getToken: async () => { throw new Error("x"); }, fetchImpl });
    await expect(noToken.request("GET", "/api/client/config")).rejects.toMatchObject({ code: "unauthenticated" });
    expect(calls).toHaveLength(0);
  });
  it("base http hors développement refusée", async () => {
    const { fetchImpl } = mockFetch(200, {});
    const bad = createClientApi({ baseUrl: "http://evil.test", getToken: async () => "t", fetchImpl });
    await expect(bad.request("GET", "/api/client/config")).rejects.toThrow(/URL du serveur/);
  });
});

describe("client API : erreurs du contrat", () => {
  const fail = async (status: number, body: unknown, headers?: Record<string, string>) => {
    const { fetchImpl } = mockFetch(status, body, headers);
    return api(fetchImpl).request("GET", "/api/client/config").catch((e: unknown) => e);
  };
  it("not_client (403)", async () => {
    const e = await fail(403, { error: "Compte exclu", code: "not_client" });
    expect(e).toBeInstanceOf(ClientApiError);
    expect(describeApiError(e)).toBe("Ce compte ne peut pas commander dans l'appli Client.");
  });
  it("maps_unavailable (503) et maps_failed (502)", async () => {
    expect(describeApiError(await fail(503, { error: "x", code: "maps_unavailable" }))).toMatch(/Recherche d'adresse indisponible/);
    expect(describeApiError(await fail(502, { error: "x", code: "maps_failed" }))).toMatch(/recherche d'adresse est indisponible/);
  });
  it("409 : devis expiré, prix changé (avec nouveau montant)", async () => {
    const e1 = await fail(409, { error: "x", code: "quote_expired" });
    const e2 = await fail(409, { error: "x", code: "price_changed", newTotalCents: 9600, previousTotalCents: 7600 });
    expect(isStaleQuoteError(e1)).toBe(true);
    expect(isStaleQuoteError(e2)).toBe(true);
    expect((e2 as ClientApiError).extra.newTotalCents).toBe(9600);
    expect(describeApiError(e2)).toMatch(/prix a changé/);
    expect(isStaleQuoteError(await fail(409, { error: "x", code: "already_authorized" }))).toBe(false);
  });
  it("429 avec Retry-After", async () => {
    const e = await fail(429, { error: "x", code: "rate_limited" }, { "Retry-After": "12" });
    expect(describeApiError(e)).toBe("Trop de demandes. Réessayez dans 12 s.");
  });
  it("401, 500 sans corps, code inconnu avec message français du serveur", async () => {
    expect(describeApiError(await fail(401, {}))).toMatch(/session a expiré/);
    expect(describeApiError(await fail(500, null))).toMatch(/momentanément indisponible/);
    expect(describeApiError(await fail(400, { error: "Adresse bizarre.", code: "autre" }))).toBe("Adresse bizarre.");
  });
  it("erreur inconnue : message générique, sans fuite", () => {
    expect(describeApiError(new Error("jeton abc"))).not.toContain("abc");
  });
  it("réseau coupé : network ; délai dépassé : timeout", async () => {
    const down: FetchImpl = async () => { throw new TypeError("Network request failed"); };
    await expect(api(down).request("GET", "/api/client/config")).rejects.toMatchObject({ code: "network" });
    vi.useFakeTimers();
    const hang: FetchImpl = () => new Promise(() => undefined);
    const pending = api(hang, 1000).request("GET", "/api/client/config").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1001);
    expect(await pending).toMatchObject({ code: "timeout" });
  });
  it("le message d'erreur ne contient ni jeton ni corps", async () => {
    const e = (await fail(400, { error: "Erreur.", code: "invalid_request" })) as ClientApiError;
    expect(JSON.stringify([e.message, e.code, e.status])).not.toContain("jeton-firebase");
  });
});

describe("lecteurs de réponses", () => {
  it("devis ferme valide", () => {
    const q = parseQuote(QUOTE);
    expect(q.price?.totalCents).toBe(7600);
    expect(q.route?.polyline).toBe("abc");
  });
  it("devis nécessaire : pas de prix ni d'identifiant", () => {
    const q = parseQuote({ ...QUOTE, requiresDevis: true, reason: "long_distance", price: null, quoteId: null });
    expect(q.requiresDevis).toBe(true);
    expect(q.price).toBeNull();
  });
  it("itinéraire absent toléré (forfait sans Routes)", () => {
    expect(parseQuote({ ...QUOTE, route: null }).route).toBeNull();
  });
  it("réponses inexploitables refusées", () => {
    expect(() => parseQuote({ ...QUOTE, price: null })).toThrow(ClientApiError);
    expect(() => parseQuote({ ...QUOTE, quoteId: null })).toThrow(ClientApiError);
    expect(() => parseQuote({ ...QUOTE, price: { ...QUOTE.price, totalCents: 76.5 } })).toThrow(ClientApiError);
    expect(() => parseQuote(null)).toThrow(ClientApiError);
    expect(() => parseOrderStarted({})).toThrow(ClientApiError);
  });
});
