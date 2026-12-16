// Corrections de l'aller-retour 1 (QA et sécurité M4c) : géocodage inverse, garde « dernière requête », anti-rebond,
// échéance du devis, changements d'heure, manifeste de confidentialité, refus des redirections.
import { afterEach, describe, expect, it, vi } from "vitest";
import appConfig from "../app.config";
import { createClientApi, MAX_RETRY_AFTER_S, type FetchImpl } from "../src/api/client";
import { ClientApiError, describeApiError, isAuthError } from "../src/api/errors";
import { endpoints } from "../src/api/endpoints";
import { parseQuote } from "../src/api/types";
import { shouldUseDeviceGeocoder } from "../src/trip/deviceFallback";
import { QUOTE_TTL_MS, quoteDeadline, quoteExpired, refreshDelayMs } from "../src/trip/quoteState";
import { createDebouncer, createLatestGuard } from "../src/trip/requestGuard";
import { skipSpringGap, whenPayload } from "../src/trip/when";

const BASE = "https://staging.example.test";
const mock = (status: number, body: unknown, headers: Record<string, string> = {}) => {
  const calls: { url: string; init: Parameters<FetchImpl>[1] }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: status < 300, status, json: async () => body, headers: { get: (n) => headers[n] ?? null } };
  };
  return { fetchImpl, calls, api: createClientApi({ baseUrl: BASE, getToken: async () => "jeton", fetchImpl }) };
};

afterEach(() => vi.useRealTimers());

describe("géocodage inverse du serveur", () => {
  it("GET avec lat/lng en paramètres, jeton Bearer, aucune redirection suivie, résultat sans nom", async () => {
    const m = mock(200, { place: { address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606, postalCode: "75001", city: "Paris" } });
    const point = await endpoints(m.api).reverse(48.8556, 2.3606);
    expect(m.calls[0]!.url).toBe(`${BASE}/api/client/places/reverse?lat=48.855600&lng=2.360600`);
    expect(m.calls[0]!.init.method).toBe("GET");
    expect(m.calls[0]!.init.headers.Authorization).toBe("Bearer jeton");
    expect(m.calls[0]!.init.body).toBeUndefined();
    expect(m.calls[0]!.init.redirect).toBe("error");
    expect(point).toEqual({ address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606 });
  });
  it("erreurs du contrat : hors zone, introuvable", async () => {
    const out = await endpoints(mock(404, { error: "x", code: "out_of_area" }).api).reverse(1, 2).catch((e: unknown) => e);
    expect(describeApiError(out)).toMatch(/hors Île-de-France/);
    const nf = await endpoints(mock(404, { code: "place_not_found" }).api).reverse(1, 2).catch((e: unknown) => e);
    expect(describeApiError(nf)).toMatch(/introuvable/);
  });
  it("repli sur le géocodeur du téléphone seulement pour maps_unavailable", () => {
    expect(shouldUseDeviceGeocoder(new ClientApiError(503, "maps_unavailable", ""))).toBe(true);
    const others = [
      new ClientApiError(404, "out_of_area", ""),
      new ClientApiError(404, "place_not_found", ""),
      new ClientApiError(502, "maps_failed", ""),
      new ClientApiError(429, "rate_limited", ""),
      new ClientApiError(0, "network", ""),
      new Error("x"),
      null,
    ];
    for (const e of others) expect(shouldUseDeviceGeocoder(e)).toBe(false);
  });
});

describe("garde « dernière requête » et anti-rebond", () => {
  it("une réponse périmée est ignorée, la dernière gagne", () => {
    const g = createLatestGuard();
    const a = g.next();
    const b = g.next();
    expect(g.isCurrent(a)).toBe(false);
    expect(g.isCurrent(b)).toBe(true);
    g.invalidate();
    expect(g.isCurrent(b)).toBe(false);
  });
  it("anti-rebond : seule la dernière exécution programmée a lieu, annulation possible", () => {
    vi.useFakeTimers();
    const d = createDebouncer(300);
    const fn = vi.fn();
    d.run(() => fn("a"));
    vi.advanceTimersByTime(200);
    d.run(() => fn("b"));
    vi.advanceTimersByTime(200);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(fn.mock.calls).toEqual([["b"]]);
    d.run(() => fn("c"));
    d.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("échéance du devis", () => {
  const received = Date.parse("2026-12-16T10:00:00.000Z");
  it("calculée depuis la réception, plafonnée à la durée de vie", () => {
    expect(quoteDeadline("2026-12-16T10:10:00.000Z", received)).toBe(received + 600_000);
    expect(quoteDeadline("2026-12-16T10:05:00.000Z", received)).toBe(received + 300_000);
  });
  it("téléphone en retard, en avance ou expiresAt absurde : durée de vie par défaut, jamais de boucle ni de délai énorme", () => {
    for (const expiresAt of ["2026-12-16T08:00:00.000Z", "2026-12-16T09:59:00.000Z", "2026-12-16T13:00:00.000Z", "9999-12-31T23:59:59.000Z"]) {
      expect(quoteDeadline(expiresAt, received)).toBe(received + QUOTE_TTL_MS);
      const delay = refreshDelayMs(expiresAt, received, received)!;
      expect(delay).toBeGreaterThanOrEqual(1000);
      expect(delay).toBeLessThanOrEqual(QUOTE_TTL_MS);
    }
    expect(refreshDelayMs("9999-12-31T23:59:59.000Z", received)!).toBeLessThanOrEqual(2 ** 31 - 1);
  });
  it("expiré selon l'heure de réception, pas selon l'horloge brute du serveur", () => {
    // Téléphone en avance d'une heure : expiresAt (10:10) est « passé » à 11:00, mais le devis reçu à 11:00 vit 10 min.
    const phoneNow = Date.parse("2026-12-16T11:00:00.000Z");
    expect(quoteExpired("2026-12-16T10:10:00.000Z", phoneNow, undefined, phoneNow)).toBe(false);
    expect(quoteExpired("2026-12-16T10:10:00.000Z", phoneNow + 599_000, undefined, phoneNow)).toBe(true);
  });
});

describe("changements d'heure (Paris)", () => {
  it("heure inexistante de mars : avant -> 01:55, après -> 03:00 ; les autres jours inchangés", () => {
    const gap = new Date("2027-03-28T02:30:00Z");
    expect(skipSpringGap(gap).toISOString()).toBe("2027-03-28T03:00:00.000Z");
    expect(skipSpringGap(gap, "backward").toISOString()).toBe("2027-03-28T01:55:00.000Z");
    const other = new Date("2027-03-27T02:30:00Z");
    expect(skipSpringGap(other)).toBe(other);
  });
  it("heure ambiguë d'octobre : première occurrence (+02:00) explicite ; autres heures sans fuseau", () => {
    expect(whenPayload("later", new Date("2027-10-31T02:30:00Z"))).toEqual({ mode: "later", at: "2027-10-31T02:30:00+02:00" });
    expect(whenPayload("later", new Date("2027-10-31T03:30:00Z"))).toEqual({ mode: "later", at: "2027-10-31T03:30" });
    expect(whenPayload("later", new Date("2027-10-30T02:30:00Z"))).toEqual({ mode: "later", at: "2027-10-30T02:30" });
  });
});

describe("erreurs et lecteurs", () => {
  it("401 quel que soit le code : session expirée ; 429 sans code : rate_limited ; Retry-After plafonné", async () => {
    const e401 = await mock(401, { code: "invalid_request" }).api.request("GET", "/api/client/config").catch((e: unknown) => e);
    expect(isAuthError(e401)).toBe(true);
    const e429 = (await mock(429, {}, { "Retry-After": "86400" }).api.request("GET", "/api/client/config").catch((e: unknown) => e)) as ClientApiError;
    expect(e429.code).toBe("rate_limited");
    expect(e429.retryAfterSeconds).toBe(MAX_RETRY_AFTER_S);
    expect(describeApiError(e429)).toBe(`Trop de demandes. Réessayez dans ${MAX_RETRY_AFTER_S} s.`);
  });
  it("code serveur « constructor » : message texte", () => {
    expect(typeof describeApiError(new ClientApiError(400, "constructor", "Message."))).toBe("string");
  });
  it("détail de prix incohérent avec le total : non affiché (le total du serveur reste le prix)", () => {
    const q = parseQuote({
      quoteId: "q",
      expiresAt: null,
      requiresDevis: false,
      reason: null,
      price: { totalCents: 7600, currency: "EUR", horsForfait: false, breakdown: [{ code: "base", label: "x", amountCents: 5000 }] },
      route: null,
      when: { mode: "now", departureAt: "x", immediate: true },
      deferredHold: false,
    });
    expect(q.price!.totalCents).toBe(7600);
    expect(q.price!.breakdown).toEqual([]);
  });
  it("base https stricte : identifiants, fragment, requête et chemin refusés", async () => {
    const api = (baseUrl: string) => createClientApi({ baseUrl, getToken: async () => "t", fetchImpl: mock(200, {}).fetchImpl });
    for (const raw of ["https://u:p@x.test", "https://x.test#a", "https://x.test?a=1", "https://x.test/chemin"]) {
      await expect(api(raw).request("GET", "/api/client/config"), raw).rejects.toThrow(/URL du serveur/);
    }
  });
});

describe("manifeste de confidentialité iOS", () => {
  const KEYS = ["APP_VARIANT", "EXPO_PUBLIC_FIREBASE_PROJECT_ID", "EXPO_PUBLIC_API_BASE_URL"] as const;
  it("déclare la position précise : liée au compte, sans pistage, fonctionnement de l'appli", () => {
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    Object.assign(process.env, { APP_VARIANT: "staging", EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto-staging-1dec9", EXPO_PUBLIC_API_BASE_URL: "https://izymoto-staging.vercel.app" });
    try {
      const types = (appConfig({ config: {} } as never).ios?.privacyManifests?.NSPrivacyCollectedDataTypes ?? []) as unknown as Record<string, unknown>[];
      const loc = types.find((t) => t.NSPrivacyCollectedDataType === "NSPrivacyCollectedDataTypePreciseLocation");
      expect(loc).toMatchObject({
        NSPrivacyCollectedDataTypeLinked: true,
        NSPrivacyCollectedDataTypeTracking: false,
        NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
      });
    } finally {
      for (const k of KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});
