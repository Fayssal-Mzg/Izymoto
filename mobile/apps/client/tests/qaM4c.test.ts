// QA M4c-0 / M4c : cas hostiles sur le client API, les lecteurs de réponses, les dates, les dernières adresses,
// les permissions et la conformité au contrat (docs/api/client-v1.md). `it("BUG corrigé : …")` = défaut connu, à corriger.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import appConfig from "../app.config";
import { createClientApi, normalizeBaseUrl, type FetchImpl } from "../src/api/client";
import { ClientApiError, describeApiError, GENERIC_ERROR, isAuthError, isStaleQuoteError } from "../src/api/errors";
import { endpoints } from "../src/api/endpoints";
import { parseConfigSavedMax, parseOrderStarted, parsePlaceDetails, parseQuote, parseSavedPlace, parseSavedPlaces, parseSuggestions } from "../src/api/types";
import { LOCATION_PERMISSION_TEXT, nextLocationStep } from "../src/home/locationFlow";
import { decodePolyline } from "../src/trip/polyline";
import { quoteExpired, refreshDelayMs } from "../src/trip/quoteState";
import { RECENTS_KEY, RECENTS_MAX, addRecent, parseRecents, serializeRecents } from "../src/trip/recents";
import { SESSION_TOKEN_PATTERN, makeSessionToken, searchableInput } from "../src/trip/sessionToken";
import { formatCents } from "../src/trip/format";
import { clampLater, dayOptions, defaultLater, laterBounds, parisWall, stepWall, validateLater, whenPayload, withDay } from "../src/trip/when";

const BASE = "https://staging.example.test";
const POINT = { address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606, ref: { placeId: "ChIJ1" } };
const QUOTE = {
  quoteId: "q-1",
  expiresAt: "2026-12-16T10:10:00.000Z",
  requiresDevis: false,
  reason: null,
  price: { totalCents: 7600, currency: "EUR", horsForfait: false, breakdown: [{ code: "base", label: "Forfait", amountCents: 7600 }] },
  route: { distanceMeters: 17850, durationSeconds: 1380, polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@" },
  when: { mode: "now", departureAt: "2026-12-16T10:15:00.000Z", immediate: true },
  depart: POINT,
  arrivee: POINT,
  deferredHold: false,
};

function mockFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: { url: string; init: Parameters<FetchImpl>[1] }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: (n) => headers[n] ?? null } };
  };
  return { fetchImpl, calls };
}
const api = (fetchImpl: FetchImpl, getToken: () => Promise<string> = async () => "jeton-firebase", timeoutMs?: number) =>
  createClientApi({ baseUrl: BASE, getToken, fetchImpl, timeoutMs });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------------------------------------------
describe("réponses serveur piégées : devis", () => {
  const bad = (patch: Record<string, unknown>) => () => parseQuote({ ...QUOTE, ...patch });
  it("types faux refusés par une ClientApiError, jamais une exception brute", () => {
    for (const raw of [undefined, null, 42, "x", [], true, { ...QUOTE, when: null }, { ...QUOTE, when: "now" }, { ...QUOTE, price: "76" }, { ...QUOTE, price: [] }]) {
      expect(() => parseQuote(raw)).toThrow(ClientApiError);
    }
    expect(bad({ price: { ...QUOTE.price, totalCents: "7600" } })).toThrow(ClientApiError);
    expect(bad({ price: { ...QUOTE.price, breakdown: "x" } })).toThrow(ClientApiError);
    expect(bad({ price: { ...QUOTE.price, breakdown: [null] } })).toThrow(ClientApiError);
    expect(bad({ route: { distanceMeters: "1", durationSeconds: 1, polyline: "" } })).toThrow(ClientApiError);
    expect(bad({ route: { distanceMeters: 1, durationSeconds: 1, polyline: 5 } })).toThrow(ClientApiError);
    expect(bad({ when: { mode: "now" } })).toThrow(ClientApiError); // departureAt manquant
  });
  it("prix négatif, non entier, NaN, Infinity refusés", () => {
    for (const v of [-1, -7600, 76.5, NaN, Infinity, -Infinity, null]) {
      expect(bad({ price: { ...QUOTE.price, totalCents: v } }), String(v)).toThrow(ClientApiError);
    }
  });
  it("champs en trop (secrets, uid, HTML) non conservés", () => {
    const q = parseQuote({ ...QUOTE, clientSecret: "pi_secret", uid: "u1", __proto__: { admin: true }, price: { ...QUOTE.price, discount: -500, extra: "<b>x</b>" } });
    const dump = JSON.stringify(q);
    expect(dump).not.toMatch(/pi_secret|uid|admin|discount|<b>/);
    expect(Object.keys(q).sort()).toEqual(["arrivee", "deferredHold", "depart", "expiresAt", "price", "quoteId", "reason", "requiresDevis", "route", "when"]);
  });
  it("requiresDevis : un prix éventuel n'est pas exploitable pour commander mais n'invente pas d'identifiant", () => {
    const q = parseQuote({ ...QUOTE, requiresDevis: true, quoteId: null, reason: "long_distance" });
    expect(q.quoteId).toBeNull();
  });
  it("mode inconnu : replié sur « now » (jamais un mode arbitraire)", () => {
    expect(parseQuote({ ...QUOTE, when: { mode: "<script>", departureAt: "x" } }).when.mode).toBe("now");
  });
  it("prix plafonné à 10 000 € : le plafond est accepté, au-delà refusé (M4c, aller-retour 1)", () => {
    const q = parseQuote({ ...QUOTE, price: { ...QUOTE.price, totalCents: 1_000_000, breakdown: [] } });
    expect(q.price!.totalCents).toBe(1_000_000);
    expect(bad({ price: { ...QUOTE.price, totalCents: 1_000_001, breakdown: [] } })).toThrow(ClientApiError);
  });
  it("BUG corrigé : prix absurde (entier non sûr, 1e300 centimes) accepté par le lecteur de devis", () => {
    expect(bad({ price: { ...QUOTE.price, totalCents: 1e300 } })).toThrow(ClientApiError);
  });
  it("BUG corrigé : détail de prix négatif ou incohérent (somme != total, contrat §4) accepté", () => {
    expect(bad({ price: { ...QUOTE.price, breakdown: [{ code: "base", label: "x", amountCents: -999999 }] } })).toThrow(ClientApiError);
  });
  it("BUG corrigé : un devis ferme sans itinéraire exploitable n'est pas écarté quand durée/distance sont négatives", () => {
    expect(bad({ route: { distanceMeters: -5, durationSeconds: -10, polyline: "x" } })).toThrow(ClientApiError);
  });
  it("commande : secrets de paiement jamais conservés, type d'intention replié sur « payment »", () => {
    const o = parseOrderStarted({ orderId: "o", intentType: "weird", clientSecret: "pi_secret", ephemeralKeySecret: "ek", customerId: "cus", totalCents: 100, holdScheduledFor: 5 });
    expect(o).toEqual({ orderId: "o", intentType: "payment", totalCents: 100, holdScheduledFor: null, payment: { clientSecret: "pi_secret", customerId: "cus", ephemeralKeySecret: "ek" } });
    expect(parseOrderStarted({ orderId: "o", intentType: "payment", totalCents: 100 }).payment).toBeNull();
    expect(() => parseOrderStarted({ orderId: "o", intentType: "payment", totalCents: -1 })).toThrow(ClientApiError);
    expect(() => parseOrderStarted({ orderId: 5, totalCents: 1 })).toThrow(ClientApiError);
  });
});

describe("réponses serveur piégées : adresses et lieux", () => {
  it("suggestions : liste absente ou mal typée refusée, secondaryText facultatif", () => {
    expect(() => parseSuggestions({})).toThrow(ClientApiError);
    expect(() => parseSuggestions({ suggestions: "x" })).toThrow(ClientApiError);
    expect(() => parseSuggestions({ suggestions: [{ placeId: 1, primaryText: "a", description: "b" }] })).toThrow(ClientApiError);
    expect(parseSuggestions({ suggestions: [{ placeId: "p", primaryText: "a", description: "b", secondaryText: 5 }] })[0]!.secondaryText).toBe("");
  });
  it("URL ou HTML dans une adresse : conservés comme texte inerte, aucun champ supplémentaire n'en est déduit", () => {
    const hostile = '<img src=x onerror=alert(1)> https://evil.test/?a=1 javascript:alert(1)';
    const s = parseSuggestions({ suggestions: [{ placeId: "p", primaryText: hostile, secondaryText: hostile, description: hostile, url: "https://evil.test" }] })[0]!;
    expect(Object.keys(s).sort()).toEqual(["description", "placeId", "primaryText", "secondaryText"]);
    const place = parsePlaceDetails({ place: { address: hostile, lat: 48.8, lng: 2.3, name: hostile, redirect: "https://evil.test" } });
    expect(Object.keys(place).sort()).toEqual(["address", "lat", "lng", "name"]);
  });
  it("détail de lieu : coordonnées non numériques ou non finies refusées", () => {
    for (const lat of ["48.8", NaN, Infinity, null, undefined]) {
      expect(() => parsePlaceDetails({ place: { address: "a", lat, lng: 2 } }), String(lat)).toThrow(ClientApiError);
    }
    expect(() => parsePlaceDetails({})).toThrow(ClientApiError);
    expect(() => parsePlaceDetails({ place: null })).toThrow(ClientApiError);
  });
  it("BUG corrigé : détail de lieu : latitude/longitude hors bornes (999) acceptées puis renvoyées au devis", () => {
    expect(() => parsePlaceDetails({ place: { address: "a", lat: 999, lng: 2 } })).toThrow(ClientApiError);
  });
  it("BUG corrigé : détail de lieu : adresse vide acceptée (le devis la refusera, mais le point entre dans le brouillon et les dernières adresses)", () => {
    expect(() => parsePlaceDetails({ place: { address: "", lat: 48.8, lng: 2.3 } })).toThrow(ClientApiError);
  });
  it("BUG corrigé : lieu enregistré : coordonnées hors bornes acceptées (les dernières adresses, elles, les rejettent)", () => {
    expect(() => parseSavedPlace({ id: "a", kind: "home", label: "x", address: "y", lat: 91, lng: 0 })).toThrow(ClientApiError);
  });
  it("lieu enregistré : genre inconnu replié sur « other », champs en trop ignorés, liste mal typée refusée", () => {
    const p = parseSavedPlace({ id: "a", kind: "admin", label: "x", address: "y", lat: 1, lng: 2, uid: "u", createdAt: "z" });
    expect(p).toEqual({ id: "a", kind: "other", label: "x", address: "y", lat: 1, lng: 2 });
    expect(() => parseSavedPlaces({ places: {} })).toThrow(ClientApiError);
    expect(() => parseSavedPlaces({ places: [null] })).toThrow(ClientApiError);
  });
  it("limite de lieux : valeur absurde repliée sur 20", () => {
    for (const v of [0, -3, 2.5, "20", null, NaN, undefined]) expect(parseConfigSavedMax({ savedPlacesMax: v })).toBe(20);
    expect(parseConfigSavedMax({ savedPlacesMax: 7 })).toBe(7);
  });
});

describe("polyligne piégée", () => {
  it("bornes : 200 000 caractères acceptés, 200 001 refusés", () => {
    // « ?? » = 2 octets → (0,0) répété : 100 000 points valides.
    expect(decodePolyline("??".repeat(100_000))).toHaveLength(100_000);
    expect(decodePolyline("??".repeat(100_000) + "?")).toEqual([]);
  });
  it("coordonnées hors bornes, octet d'échappement, saut gigantesque : liste vide", () => {
    expect(decodePolyline("~~~~~~~~~~@")).toEqual([]); // valeur à plus de 7 octets
    expect(decodePolyline("_ulLnnqC" + "_ulLnnqC".repeat(2000))).toEqual([]); // dérive hors du globe
    expect(decodePolyline("\u0000\u0001")).toEqual([]);
    expect(decodePolyline("<script>alert(1)</script>")).toEqual([]);
  });
  it("types non chaîne : liste vide", () => {
    for (const v of [null, undefined, 5, {}, []]) expect(decodePolyline(v as never)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("expiration du devis", () => {
  const NOW = Date.parse("2026-12-16T10:00:00.000Z");
  it("expiresAt passé ou invalide", () => {
    expect(quoteExpired("2026-12-16T09:00:00.000Z", NOW)).toBe(true);
    expect(quoteExpired("pas une date", NOW)).toBe(false);
    expect(quoteExpired("", NOW)).toBe(false);
    expect(refreshDelayMs("pas une date", NOW)).toBeNull();
    expect(refreshDelayMs("2026-12-16T09:00:00.000Z", NOW)).toBe(1000); // plancher : pas de boucle serrée
  });
  it("limite exacte de la marge de 5 s", () => {
    expect(quoteExpired("2026-12-16T10:00:05.000Z", NOW)).toBe(true);
    expect(quoteExpired("2026-12-16T10:00:05.001Z", NOW)).toBe(false);
  });
  it("BUG corrigé : expiresAt absurde (an 9999) : délai de renouvellement > 2^31 ms, setTimeout se déclenche aussitôt (boucle de requêtes)", () => {
    const delay = refreshDelayMs("9999-12-31T23:59:59.000Z", NOW);
    expect(delay === null || delay <= 2 ** 31 - 1).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("client API : base, chemin, jeton", () => {
  it("base : schémas exotiques, http distant et http local en production refusés", () => {
    for (const raw of [undefined, "", "   ", "ftp://x.test", "javascript:alert(1)", "//x.test", "x.test", "https://", "https:///x", "http://evil.test", "http://localhost.evil.test", "http://localhost:3000@evil.test", "https://a b.test", "file:///etc/passwd", "data:text/plain,x"]) {
      expect(() => normalizeBaseUrl(raw), String(raw)).toThrow();
    }
    vi.stubEnv("NODE_ENV", "production");
    expect(() => normalizeBaseUrl("http://localhost:3000")).toThrow();
    expect(() => normalizeBaseUrl("http://10.0.2.2:3000")).toThrow();
    vi.stubEnv("NODE_ENV", "development");
    expect(normalizeBaseUrl("http://localhost:3000/")).toBe("http://localhost:3000");
    expect(normalizeBaseUrl(" https://izymoto.com/// ")).toBe("https://izymoto.com");
  });
  it("BUG corrigé : base https avec identifiants ou fragment/requête acceptée (https://user:pw@h, https://h#, https://h?x) : la route finirait dans le fragment", () => {
    for (const raw of ["https://user:pw@staging.example.test", "https://staging.example.test#", "https://staging.example.test?x=1"]) {
      expect(() => normalizeBaseUrl(raw), raw).toThrow();
    }
  });
  it("chemins hors /api/client/ refusés, aucun appel réseau", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    const a = api(fetchImpl);
    for (const p of ["/api/admin/x", "/api/client", "/api/client/", "api/client/x", "/api/client/../admin", "/api/client/x?y=1", "/api/client/x#y", "/api/client/x\n", "/api/client/%2e%2e/x", "//evil.test/api/client/x", "https://evil.test/api/client/x", "/api/client/é", "/api/clients/x", "/API/client/x", ""]) {
      await expect(a.request("GET", p), JSON.stringify(p)).rejects.toThrow(/Chemin/);
    }
    expect(calls).toHaveLength(0);
  });
  it("jeton absent, vide ou getToken qui échoue : 401 unauthenticated sans appel réseau", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    for (const getToken of [async () => "", async () => { throw new Error("pas de compte"); }, async () => undefined as never]) {
      await expect(api(fetchImpl, getToken).request("GET", "/api/client/config")).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
    }
    expect(calls).toHaveLength(0);
  });
  it("le jeton est relu à chaque appel (renouvellement Firebase)", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    let n = 0;
    const a = api(fetchImpl, async () => `jeton-${++n}`);
    await a.request("GET", "/api/client/config");
    await a.request("GET", "/api/client/config");
    expect(calls.map((c) => c.init.headers.Authorization)).toEqual(["Bearer jeton-1", "Bearer jeton-2"]);
  });
  it("paramètres de requête encodés, valeurs undefined omises", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    await api(fetchImpl).request("GET", "/api/client/rides", { query: { scope: "a&b=c d", limit: 20, cursor: undefined } });
    expect(calls[0]!.url).toBe(`${BASE}/api/client/rides?scope=a%26b%3Dc+d&limit=20`);
  });
  it("un GET n'envoie jamais de corps même si on en fournit un", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    await api(fetchImpl).request("GET", "/api/client/config", { body: { uid: "x" } });
    expect(calls[0]!.init.body).toBeUndefined();
  });
});

describe("client API : statuts d'erreur", () => {
  const fail = async (status: number, body: unknown, headers?: Record<string, string>) => {
    const { fetchImpl } = mockFetch(status, body, headers);
    return (await api(fetchImpl).request("GET", "/api/client/config").catch((e: unknown) => e)) as ClientApiError;
  };
  it("401 : unauthenticated, même sans corps ; isAuthError vrai", async () => {
    for (const body of [{}, null, "texte", [], { error: "x" }]) {
      const e = await fail(401, body);
      expect(e.code).toBe("unauthenticated");
      expect(isAuthError(e)).toBe(true);
    }
  });
  it("BUG corrigé : 401 avec un code inattendu (ex. invalid_request) n'est pas traité comme une session expirée", async () => {
    expect(isAuthError(await fail(401, { error: "x", code: "invalid_request" }))).toBe(true);
  });
  it("403 not_client : message dédié ; 403 autre : message du serveur borné", async () => {
    expect(describeApiError(await fail(403, { code: "not_client" }))).toMatch(/ne peut pas commander/);
    expect(describeApiError(await fail(403, { error: "x".repeat(500), code: "forbidden" }))).toBe(GENERIC_ERROR);
  });
  it("409 : chaque code de devis périmé est reconnu, les autres 409 non", async () => {
    for (const code of ["quote_expired", "price_changed", "quote_used", "quote_not_found"]) expect(isStaleQuoteError(await fail(409, { code }))).toBe(true);
    for (const code of ["already_authorized", "quote_requires_devis", "limit_reached", "slot_taken"]) expect(isStaleQuoteError(await fail(409, { code }))).toBe(false);
    expect(describeApiError(await fail(409, { code: "limit_reached" }))).toMatch(/nombre maximal de lieux/);
  });
  it("429 : Retry-After absent, négatif, nul, texte, date HTTP, énorme", async () => {
    const generic = "Trop de demandes. Réessayez dans un instant.";
    for (const v of [undefined, "-5", "0", "abc", "Wed, 21 Oct 2026 07:28:00 GMT", ""]) {
      const e = await fail(429, { code: "rate_limited" }, v === undefined ? {} : { "Retry-After": v });
      expect(describeApiError(e), String(v)).toBe(generic);
    }
    expect(describeApiError(await fail(429, { code: "rate_limited" }, { "Retry-After": "1.2" }))).toBe("Trop de demandes. Réessayez dans 2 s.");
  });
  it("BUG corrigé : 429 avec Retry-After énorme (86400 s) : « Réessayez dans 86400 s » affiché tel quel, sans plafond", async () => {
    expect(describeApiError(await fail(429, { code: "rate_limited" }, { "Retry-After": "86400" }))).not.toMatch(/86400/);
  });
  it("429 sans code : la route se comporte comme un 4xx générique, pas comme un crash", async () => {
    const e = await fail(429, {}, { "Retry-After": "3" });
    expect(e).toBeInstanceOf(ClientApiError);
    expect(e.status).toBe(429);
  });
  it("BUG corrigé : 429 sans code dans le corps : le Retry-After n'est pas utilisé pour le message (code replié sur invalid_request)", async () => {
    expect(describeApiError(await fail(429, {}, { "Retry-After": "3" }))).toMatch(/3 s/);
  });
  it("5xx : message neutre, aucun détail du serveur (trace, HTML, SQL) n'est affiché", async () => {
    for (const status of [500, 502, 503, 504]) {
      const e = await fail(status, { error: "ECONNREFUSED 10.0.0.5:5432 <html>stack</html>", code: "boom" });
      expect(describeApiError(e)).toMatch(/momentanément indisponible/);
      expect(describeApiError(e)).not.toMatch(/ECONNREFUSED|html/);
    }
    for (const body of [null, "<html>502 Bad Gateway</html>", [], 5]) expect((await fail(502, body)).code).toBe("server_error");
  });
  it("corps d'erreur illisible (json() qui échoue) : erreur typée, pas d'exception brute", async () => {
    const fetchImpl: FetchImpl = async () => ({ ok: false, status: 400, json: async () => { throw new SyntaxError("Unexpected token <"); } });
    const e = await api(fetchImpl).request("GET", "/api/client/config").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ClientApiError);
    expect(describeApiError(e)).toBeTruthy();
  });
  it("réponse 200 illisible : corps vide, les lecteurs refusent ensuite", async () => {
    const fetchImpl: FetchImpl = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("x"); } });
    await expect(endpoints(api(fetchImpl)).quote(POINT, POINT, { mode: "now" })).rejects.toMatchObject({ code: "invalid_response" });
  });
  it("le message d'erreur ne contient jamais le jeton ni le corps de la requête", async () => {
    const { fetchImpl } = mockFetch(400, { error: "Adresse invalide.", code: "invalid_address" });
    const e = (await endpoints(api(fetchImpl)).quote({ ...POINT, address: "SECRET-ADRESSE-9" }, POINT, { mode: "now" }).catch((x: unknown) => x)) as ClientApiError;
    expect(JSON.stringify({ m: e.message, c: e.code, x: e.extra, s: e.status, d: describeApiError(e) })).not.toMatch(/jeton-firebase|SECRET-ADRESSE-9/);
  });
  it("BUG corrigé : describeApiError : un code serveur « constructor » / « toString » renvoie une fonction au lieu d'un texte", async () => {
    for (const code of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      const msg = describeApiError(await fail(400, { error: "Message.", code }));
      expect(typeof msg, code).toBe("string");
    }
  });
});

describe("client API : délais, lenteur, désordre", () => {
  it("délai propre à l'appel prioritaire sur le délai par défaut ; AbortController déclenché", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const hang: FetchImpl = (_u, init) => {
      signal = init.signal;
      return new Promise(() => undefined);
    };
    const p = api(hang, undefined, 60_000).request("GET", "/api/client/config", { timeoutMs: 500 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(501);
    expect(await p).toMatchObject({ code: "timeout", status: 0 });
    expect(signal?.aborted).toBe(true);
  });
  it("réponse très lente arrivée APRÈS le délai : ignorée, pas de double résolution ni de rejet non géré", async () => {
    vi.useFakeTimers();
    let resolveLate!: (v: Awaited<ReturnType<FetchImpl>>) => void;
    const slow: FetchImpl = () => new Promise((r) => { resolveLate = r; });
    const p = api(slow, undefined, 1000).request("GET", "/api/client/config").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1001);
    expect(await p).toMatchObject({ code: "timeout" });
    resolveLate({ ok: true, status: 200, json: async () => ({ savedPlacesMax: 3 }) });
    await vi.advanceTimersByTimeAsync(10);
  });
  it("corps de réponse qui n'arrive jamais : timeout aussi (le délai couvre json())", async () => {
    vi.useFakeTimers();
    const slowBody: FetchImpl = async () => ({ ok: true, status: 200, json: () => new Promise(() => undefined) });
    const p = api(slowBody, undefined, 1000).request("GET", "/api/client/config").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1001);
    expect(await p).toMatchObject({ code: "timeout" });
  });
  it("réponses dans le désordre : chaque appel reçoit SA réponse (pas d'état partagé dans le client)", async () => {
    vi.useFakeTimers();
    const fetchImpl: FetchImpl = (url) =>
      new Promise((resolve) => {
        const slow = url.includes("slow");
        setTimeout(() => resolve({ ok: true, status: 200, json: async () => ({ who: slow ? "lent" : "rapide" }) }), slow ? 800 : 10);
      });
    const a = api(fetchImpl);
    const first = a.request("GET", "/api/client/slow");
    const second = a.request("GET", "/api/client/fast");
    await vi.advanceTimersByTimeAsync(900);
    expect(await first).toEqual({ who: "lent" });
    expect(await second).toEqual({ who: "rapide" });
  });
  it("le minuteur est nettoyé après une réponse rapide (aucun minuteur en attente)", async () => {
    vi.useFakeTimers();
    const { fetchImpl } = mockFetch(200, {});
    await api(fetchImpl).request("GET", "/api/client/config");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("anti-rebond de la saisie : un minimum de 2 caractères utiles, espaces normalisés, 200 au plus", () => {
    for (const v of ["", " ", "a", " a ", "\n\t "]) expect(searchableInput(v)).toBeNull();
    expect(searchableInput("a".repeat(201))).toBeNull();
    expect(searchableInput("a".repeat(200))).toHaveLength(200);
    expect(searchableInput("  12 \n\t rue   de  Rivoli ")).toBe("12 rue de Rivoli");
    expect(searchableInput("<script>alert(1)</script>")).toBe("<script>alert(1)</script>"); // texte transmis tel quel (le serveur valide)
  });
  it("jeton de session : toujours conforme au contrat (8 à 64, A-Za-z0-9_-), même avec octets extrêmes", () => {
    for (const fill of [0, 255, 63, 64]) expect(makeSessionToken(new Uint8Array(32).fill(fill))).toMatch(SESSION_TOKEN_PATTERN);
    expect(makeSessionToken(new Uint8Array(64).fill(1))).toHaveLength(24);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("conformité au contrat client-v1", () => {
  it("noms de champs et routes envoyés", async () => {
    const { fetchImpl, calls } = mockFetch(200, { suggestions: [], place: { address: "a", lat: 1, lng: 2 }, ...QUOTE, orderId: "o", intentType: "payment", totalCents: 1, places: [] });
    const e = endpoints(api(fetchImpl));
    await e.savedPlacesMax();
    await e.autocomplete("12 rue", "tok12345678", { lat: 1, lng: 2 });
    await e.placeDetails("ChIJ1", "tok12345678");
    await e.quote(POINT, POINT, { mode: "later", at: "2026-12-20T14:30" });
    await e.order({ quoteId: "q", expectedTotalCents: 100 });
    await e.savedPlaces();
    await e.deleteSavedPlace("abc_DEF-1").catch(() => undefined);
    const byUrl = (suffix: string) => calls.find((c) => c.url.endsWith(suffix))!;
    expect(calls.map((c) => `${c.init.method} ${c.url.replace(BASE, "")}`)).toEqual([
      "GET /api/client/config",
      "POST /api/client/places/autocomplete",
      "POST /api/client/places/details",
      "POST /api/client/quote",
      "POST /api/client/orders",
      "GET /api/client/saved-places",
      "DELETE /api/client/saved-places/abc_DEF-1",
    ]);
    expect(Object.keys(JSON.parse(byUrl("/places/details").init.body!)).sort()).toEqual(["placeId", "sessionToken"]);
    expect(Object.keys(JSON.parse(byUrl("/quote").init.body!)).sort()).toEqual(["arrivee", "depart", "service", "when"]);
    expect(Object.keys(JSON.parse(byUrl("/orders").init.body!)).sort()).toEqual(["expectedTotalCents", "quoteId"]);
  });
  it("lieu enregistré : champs exacts du contrat §7, aucun id ni uid", async () => {
    const { fetchImpl, calls } = mockFetch(200, { place: { id: "p1", kind: "home", label: "Domicile", address: "a", lat: 1, lng: 2 } });
    const saved = await endpoints(api(fetchImpl)).saveSavedPlace({ kind: "home", label: "Domicile", point: { ...POINT, name: "Nom" } });
    expect(Object.keys(JSON.parse(calls[0]!.init.body!)).sort()).toEqual(["address", "kind", "label", "lat", "lng"]);
    expect(saved.id).toBe("p1");
    const bad = mockFetch(200, { place: null });
    await expect(endpoints(api(bad.fetchImpl)).saveSavedPlace({ kind: "home", label: "x", point: POINT })).rejects.toBeInstanceOf(ClientApiError);
    const none = mockFetch(200, null);
    await expect(endpoints(api(none.fetchImpl)).saveSavedPlace({ kind: "home", label: "x", point: POINT })).rejects.toThrow();
  });
  it("commande : montants et uid injectés dans les options ne partent pas ; note vide et bagages 0 omis", async () => {
    const { fetchImpl, calls } = mockFetch(200, { orderId: "o", intentType: "payment", totalCents: 1 });
    await endpoints(api(fetchImpl)).order({ quoteId: "q", expectedTotalCents: 5, note: "", luggage: 0, uid: "u", totalCents: 1, price: 1 } as never);
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({ quoteId: "q", expectedTotalCents: 5 });
  });
  it("devis : champs en trop du point (uid, name) filtrés, jamais de prix envoyé", async () => {
    const { fetchImpl, calls } = mockFetch(200, QUOTE);
    await endpoints(api(fetchImpl)).quote({ ...POINT, name: "N", uid: "u", price: 1 } as never, POINT, { mode: "now" });
    const body = JSON.parse(calls[0]!.init.body!);
    expect(body.depart).toEqual({ placeId: "ChIJ1" });
    expect(JSON.stringify(body)).not.toMatch(/uid|price|totalCents/);
  });
  it("identifiant de lieu à supprimer : tout caractère hors [A-Za-z0-9_-] refusé, aucun appel", async () => {
    const { fetchImpl, calls } = mockFetch(200, {});
    for (const id of ["", "a/b", "..", "a?b", "a b", "a\n", "é", "%2e"]) await expect(endpoints(api(fetchImpl)).deleteSavedPlace(id), id).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
  it("tous les codes d'erreur du contrat ont un message français (hors codes génériques)", () => {
    const contractCodes = [
      "not_client", "unauthenticated", "maps_unavailable", "maps_failed", "routes_unavailable", "routes_failed", "place_not_found",
      "invalid_address", "address_incomplete", "address_mismatch", "same_address", "distance_invalid", "invalid_date", "date_in_past",
      "date_too_soon", "date_too_far", "quote_expired", "price_changed", "quote_used", "quote_not_found", "quote_requires_devis",
      "already_authorized", "phone_required", "limit_reached", "payment_provider_failed", "server_error",
    ];
    for (const code of contractCodes) {
      const msg = describeApiError(new ClientApiError(400, code, "english raw message"));
      expect(msg, code).not.toMatch(/english raw message/);
      expect(msg.length, code).toBeGreaterThan(10);
    }
  });
  it("auth_unavailable (503) : message neutre de service indisponible", () => {
    const msg = describeApiError(new ClientApiError(503, "auth_unavailable", "Service d'authentification indisponible"));
    expect(msg).toMatch(/momentanément indisponible|Réessayez/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("dates (heure de Paris)", () => {
  const at = (iso: string) => new Date(iso);
  it("heure d'hiver : 10 h 00 UTC = 11 h 00 à Paris ; été : +2 h", () => {
    expect(parisWall(at("2027-01-15T10:00:00Z")).toISOString()).toBe("2027-01-15T11:00:00.000Z");
    expect(parisWall(at("2027-07-15T10:00:00Z")).toISOString()).toBe("2027-07-15T12:00:00.000Z");
  });
  it("changement d'heure d'été 2027 (28 mars, 01 h UTC) : heure murale avant / après", () => {
    expect(parisWall(at("2027-03-28T00:59:00Z")).toISOString()).toBe("2027-03-28T01:59:00.000Z");
    expect(parisWall(at("2027-03-28T01:00:00Z")).toISOString()).toBe("2027-03-28T03:00:00.000Z");
  });
  it("changement d'heure d'hiver 2027 (31 octobre, 01 h UTC)", () => {
    expect(parisWall(at("2027-10-31T00:59:00Z")).toISOString()).toBe("2027-10-31T02:59:00.000Z");
    expect(parisWall(at("2027-10-31T01:00:00Z")).toISOString()).toBe("2027-10-31T02:00:00.000Z");
  });
  it("minuit à Paris : passage du jour et de l'année", () => {
    expect(parisWall(at("2026-12-31T23:30:00Z")).toISOString()).toBe("2027-01-01T00:30:00.000Z");
  });
  it("borne basse 15 min et arrondi aux 5 min supérieures", () => {
    // 15 min + 1 min de marge, arrondi aux 5 min supérieures : 10:00 -> 10:16 -> 10:20 ; 10:04 -> 10:20 ; 10:05 -> 10:21 -> 10:25.
    const now = (hhmm: string) => at(`2027-01-15T${hhmm}:00Z`); // + 1 h = Paris
    expect(laterBounds(now("09:00")).min.toISOString()).toBe("2027-01-15T10:20:00.000Z");
    expect(laterBounds(now("09:01")).min.toISOString()).toBe("2027-01-15T10:20:00.000Z");
    expect(laterBounds(now("09:04")).min.toISOString()).toBe("2027-01-15T10:20:00.000Z");
    expect(laterBounds(now("09:05")).min.toISOString()).toBe("2027-01-15T10:25:00.000Z");
    expect(laterBounds(now("09:06")).min.toISOString()).toBe("2027-01-15T10:25:00.000Z");
    for (let m = 0; m < 60; m++) expect(laterBounds(at(`2027-01-15T09:${String(m).padStart(2, "0")}:00Z`)).min.getUTCMinutes() % 5).toBe(0);
  });
  it("validateLater : 14 min refusé, 20 min accepté (15 min + marge, arrondi), un an accepté, un an + 5 min refusé", () => {
    const now = at("2027-01-15T09:00:00Z");
    const wall = parisWall(now).getTime();
    expect(validateLater(new Date(wall + 14 * 60_000), now)).toMatch(/au moins 15 minutes/);
    expect(validateLater(new Date(wall + 15 * 60_000), now)).toMatch(/au moins 15 minutes/);
    expect(validateLater(new Date(wall + 20 * 60_000), now)).toBeNull();
    expect(validateLater(new Date(wall + 365 * 86_400_000), now)).toBeNull();
    expect(validateLater(new Date(wall + 365 * 86_400_000 + 5 * 60_000), now)).toMatch(/l'année/);
    expect(validateLater(new Date(wall - 3_600_000), now)).not.toBeNull();
  });
  it("clampLater / stepWall / withDay ne sortent jamais des bornes, même avec des entrées extrêmes", () => {
    const now = at("2027-06-01T10:00:00Z");
    const { min, max } = laterBounds(now);
    expect(clampLater(new Date(0), now).getTime()).toBe(min.getTime());
    expect(clampLater(new Date(8.64e15), now).getTime()).toBe(max.getTime());
    expect(stepWall(min, -5, now).getTime()).toBe(min.getTime());
    expect(stepWall(max, 5, now).getTime()).toBe(max.getTime());
    expect(withDay(min, new Date(Date.UTC(1999, 0, 1)), now).getTime()).toBe(min.getTime());
    expect(withDay(min, new Date(Date.UTC(2999, 0, 1)), now).getTime()).toBe(max.getTime());
    expect(defaultLater(now).getTime()).toBeGreaterThanOrEqual(min.getTime());
    expect(defaultLater(now).getUTCMinutes() % 5).toBe(0);
  });
  it("charge utile « when » : heure murale AAAA-MM-JJTHH:mm sans fuseau, jamais de Z", () => {
    expect(whenPayload("later", new Date(Date.UTC(2027, 2, 28, 14, 30)))).toEqual({ mode: "later", at: "2027-03-28T14:30" });
    expect(whenPayload("later", null)).toEqual({ mode: "now" });
    expect(whenPayload("now", new Date())).toEqual({ mode: "now" });
    expect(whenPayload("later", new Date(Date.UTC(2027, 0, 1, 0, 5)))).toEqual({ mode: "later", at: "2027-01-01T00:05" });
  });
  it("jours proposés : 14 jours consécutifs sans trou ni doublon à travers le changement d'heure", () => {
    const days = dayOptions(at("2027-03-20T10:00:00Z"), 14);
    expect(days).toHaveLength(14);
    for (let i = 1; i < days.length; i++) expect(days[i]!.getTime() - days[i - 1]!.getTime()).toBe(86_400_000);
    expect(days.some((d) => d.toISOString().startsWith("2027-03-28"))).toBe(true);
  });
  it("29 février 2028 (année bissextile) : borne d'un an cohérente", () => {
    const now = at("2027-03-01T10:00:00Z");
    expect(laterBounds(now).max.toISOString().slice(0, 10)).toBe("2028-02-29");
  });
  it("BUG corrigé : nuit du passage à l'heure d'été (28 mars 2027) : le plus tôt proposé tombe dans l'heure inexistante 02:xx (heure murale qui n'existe pas à Paris)", () => {
    const min = laterBounds(at("2027-03-28T00:50:00Z")).min; // 01 h 50 à Paris, +15 min = 02 h 05 inexistante
    expect(min.getUTCHours()).not.toBe(2);
  });
  it("BUG corrigé : les secondes de « maintenant » sont ignorées : à 10:00:59 le plus tôt proposé (10:15) est à 14 min 01 s, donc refusé par le serveur (date_too_soon)", () => {
    const now = at("2027-01-15T09:00:59Z");
    const minPariswall = laterBounds(now).min.getTime();
    const leadMs = minPariswall - (parisWall(now).getTime() + 59_000);
    expect(leadMs).toBeGreaterThanOrEqual(15 * 60_000);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("dernières adresses : stockage, isolement, corruption", () => {
  const p = (n: number, extra: object = {}) => ({ address: `${n} rue X, 75001 Paris`, lat: 48.8, lng: 2.3, ...extra });
  it("clé par compte : deux comptes n'ont jamais la même clé ; uid vide ne donne pas la clé nue partagée", () => {
    expect(RECENTS_KEY + "uidA").not.toBe(RECENTS_KEY + "uidB");
    expect(RECENTS_KEY.endsWith(".")).toBe(true);
  });
  it("limite 10 : l'entrée la plus ancienne sort, aucun doublon (casse et espaces)", () => {
    let list: ReturnType<typeof addRecent> = [];
    for (let i = 0; i < 25; i++) list = addRecent(list, p(i));
    expect(list).toHaveLength(RECENTS_MAX);
    expect(list.map((x) => x.address.split(" ")[0])).not.toContain("0");
    list = addRecent(list, { ...p(20), address: "  20 RUE x, 75001 PARIS  " });
    expect(list).toHaveLength(RECENTS_MAX);
    expect(list[0]!.address).toBe("20 RUE x, 75001 PARIS");
  });
  it("addRecent n'altère pas la liste d'entrée et ne conserve que adresse, coordonnées et nom", () => {
    const base = [p(1)];
    const out = addRecent(base, { ...p(2), uid: "u", secret: "s" } as never);
    expect(base).toHaveLength(1);
    expect(Object.keys(out[0]!).sort()).toEqual(["address", "lat", "lng"]);
  });
  it("données corrompues : JSON invalide, types faux, énormes, __proto__, tableau géant", () => {
    for (const raw of ["", "null", "123", '"x"', "[", "{", "undefined", "[[]]", "[null,1,'a']", '{"__proto__":{"a":1}}']) expect(parseRecents(raw), raw).toEqual([]);
    const giant = JSON.stringify(Array.from({ length: 5000 }, (_, i) => p(i)));
    expect(parseRecents(giant)).toHaveLength(RECENTS_MAX);
    expect(parseRecents(JSON.stringify([p(1, { name: "n".repeat(10_000) })]))[0]!.name).toHaveLength(120);
    expect(parseRecents(JSON.stringify([{ address: "a".repeat(301), lat: 1, lng: 1 }]))).toEqual([]);
    expect(parseRecents(JSON.stringify([{ address: "   ", lat: 1, lng: 1 }]))).toEqual([]);
    expect(parseRecents(JSON.stringify([p(1, { __proto__: { admin: true }, uid: "u" })]))[0]).toEqual(p(1));
    expect(parseRecents(JSON.stringify([{ address: "x", lat: null, lng: 1 }, { address: "x", lat: 1e400, lng: 1 }]))).toEqual([]);
    expect(parseRecents(JSON.stringify([{ address: "x", lat: 90.0001, lng: 1 }, { address: "x", lat: 1, lng: -180.5 }]))).toEqual([]);
  });
  it("HTML ou URL dans une adresse mémorisée : texte inerte conservé, jamais interprété", () => {
    const out = parseRecents(JSON.stringify([p(1, { address: '<a href="https://evil.test">x</a>' })]));
    expect(out[0]!.address).toBe('<a href="https://evil.test">x</a>');
  });
  it("aller-retour sérialisé stable et borné à 10", () => {
    const many = Array.from({ length: 30 }, (_, i) => p(i));
    expect(JSON.parse(serializeRecents(many))).toHaveLength(RECENTS_MAX);
    expect(parseRecents(serializeRecents(many.slice(0, 3)))).toEqual(many.slice(0, 3));
  });
  it("BUG corrigé : dernières adresses : redoubler une adresse (casse différente) sans nom efface le nom d'affichage déjà mémorisé", () => {
    const out = addRecent([p(1, { name: "Maison" })], { ...p(1), address: "1 RUE X, 75001 PARIS" });
    expect(out[0]!.name).toBe("Maison");
  });
});

describe("dernières adresses : effacement à la déconnexion (lecture du code de session)", () => {
  const src = readFileSync(join(__dirname, "..", "src", "session.tsx"), "utf8");
  it("clearLocalUserData supprime la clé par compte et le brouillon ; appelé à la déconnexion et à la suppression de compte", () => {
    expect(src).toMatch(/removeItem\(RECENTS_KEY \+ uid\)/);
    expect(src).toMatch(/clearDraft\(\)/);
    expect(src.match(/clearLocalUserData\(/g)!.length).toBeGreaterThanOrEqual(3); // définition + signOut + closeLocalSession
  });
  const hooks = readFileSync(join(__dirname, "..", "src", "trip", "hooks.ts"), "utf8");
  it("useRecents lit et écrit uniquement sous la clé du compte connecté", () => {
    expect(hooks).toMatch(/getItem\(RECENTS_KEY \+ uid\)/);
    expect(hooks).toMatch(/setItem\(RECENTS_KEY \+ uid/);
    expect(hooks).not.toMatch(/getItem\(RECENTS_KEY\)/);
  });
  it("BUG corrigé : useRecents : au changement de compte (uid), la liste du compte précédent reste en mémoire tant que la lecture du nouveau compte n'a pas abouti, et n'est jamais vidée si uid devient undefined", () => {
    expect(hooks).toMatch(/setRecents\(\[\]\)/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("lieux enregistrés (limite, doublons) : ce que fait l'appli", () => {
  const lieux = readFileSync(join(__dirname, "..", "app", "lieux.tsx"), "utf8");
  it("nom borné à 40 caractères avant l'envoi, suppression par identifiant validé", () => {
    expect(lieux).toMatch(/finalLabel\.slice\(0, 40\)/);
  });
  it("limite_reached (409) a un message français ; la limite vient de /config et se replie sur 20", () => {
    expect(describeApiError(new ClientApiError(409, "limit_reached", ""))).toMatch(/nombre maximal/);
    expect(parseConfigSavedMax({ savedPlacesMax: 20 })).toBe(20);
  });
  it("doublons domicile/travail : l'appli n'en crée pas elle-même, le serveur remplace (contrat §7)", async () => {
    const { fetchImpl, calls } = mockFetch(200, { place: { id: "h2", kind: "home", label: "Domicile", address: "b", lat: 1, lng: 2 } });
    const e = endpoints(api(fetchImpl));
    await e.saveSavedPlace({ kind: "home", label: "Domicile", point: POINT });
    await e.saveSavedPlace({ kind: "home", label: "Domicile", point: { ...POINT, address: "autre" } });
    expect(calls.every((c) => c.init.method === "POST")).toBe(true); // jamais d'id local fabriqué
  });
  it("BUG corrigé : écran Lieux : aucune vérification locale de la limite avant l'envoi (la limite n'est contrôlée que par le 409 du serveur) ni de doublon d'adresse « Autre »", () => {
    expect(lieux).toMatch(/places\.length\s*>=\s*max/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("permissions de position", () => {
  const env = { APP_VARIANT: "staging", EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto-staging-1dec9", EXPO_PUBLIC_API_BASE_URL: "https://izymoto-staging.vercel.app" };
  const config = (() => {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      return appConfig({ config: {} } as never);
    } finally {
      for (const k of Object.keys(env)) if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  })();
  it("aucune position en arrière-plan : Android bloquée, iOS sans mode d'arrière-plan ni « Always »", () => {
    expect(config.android?.blockedPermissions).toContain("android.permission.ACCESS_BACKGROUND_LOCATION");
    const plist = (config.ios?.infoPlist ?? {}) as Record<string, unknown>;
    expect(plist.UIBackgroundModes).toBeUndefined();
    expect(Object.keys(plist).filter((k) => /Always/i.test(k))).toEqual([]);
    expect(config.android?.permissions ?? []).not.toContain("android.permission.ACCESS_BACKGROUND_LOCATION");
    expect(config.android?.permissions ?? []).not.toContain("android.permission.FOREGROUND_SERVICE_LOCATION");
  });
  it("plugin expo-location : texte unique en français, tous les modes « toujours » désactivés", () => {
    const entry = (config.plugins as unknown[]).find((x) => Array.isArray(x) && x[0] === "expo-location") as [string, Record<string, unknown>];
    expect(entry[1].locationWhenInUsePermission).toBe(LOCATION_PERMISSION_TEXT);
    for (const k of ["locationAlwaysAndWhenInUsePermission", "locationAlwaysPermission", "isIosBackgroundLocationEnabled", "isAndroidBackgroundLocationEnabled", "isAndroidForegroundServiceEnabled"]) {
      expect(entry[1][k] === false || entry[1][k] === undefined, k).toBe(true);
    }
  });
  it("le code n'appelle aucune API de position d'arrière-plan ni de suivi continu", () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
    const root = join(__dirname, "..");
    const files = [...walk(join(root, "src")), ...walk(join(root, "app"))].filter((f) => /\.(ts|tsx)$/.test(f));
    const all = files.map((f) => readFileSync(f, "utf8")).join("\n");
    expect(all).not.toMatch(/requestBackgroundPermissionsAsync|startLocationUpdatesAsync|watchPositionAsync|watchHeadingAsync|TaskManager|startGeofencingAsync/);
    expect(all).toMatch(/requestForegroundPermissionsAsync/);
  });
  it("refus géré : définitif → saisie manuelle ; refus simple → explication ; accord → prêt", () => {
    expect(nextLocationStep({ granted: false, canAskAgain: false })).toBe("manual");
    expect(nextLocationStep({ granted: false, canAskAgain: true })).toBe("explain");
    expect(nextLocationStep({ granted: true, canAskAgain: false })).toBe("ready");
    expect(nextLocationStep({ granted: true, canAskAgain: true })).toBe("ready");
    expect(nextLocationStep({} as never)).toBe("manual");
  });
  it("aucune position (latitude/longitude) n'est envoyée au serveur par les routes de l'accueil et de la commande", async () => {
    const { fetchImpl, calls } = mockFetch(200, { suggestions: [], ...QUOTE });
    const e = endpoints(api(fetchImpl));
    await e.autocomplete("12 rue", "tok12345678"); // sans position : pas de « near »
    expect(JSON.parse(calls[0]!.init.body!)).not.toHaveProperty("near");
  });
});
