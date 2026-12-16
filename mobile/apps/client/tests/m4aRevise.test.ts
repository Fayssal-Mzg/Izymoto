// Contrat serveur M4a révisé (D-034) : le devis ne reçoit que des références, nouveaux codes d'erreur, anciens
// enregistrements sans référence.
import { describe, expect, it } from "vitest";
import { createClientApi, type FetchImpl } from "../src/api/client";
import { ClientApiError, describeApiError } from "../src/api/errors";
import { endpoints } from "../src/api/endpoints";
import { parseQuote, readPlaceRef } from "../src/api/types";
import { shortcutAction, findShortcut } from "../src/home/shortcuts";
import { addRecent, parseRecents, serializeRecents } from "../src/trip/recents";

const BASE = "https://staging.example.test";
const mock = (status: number, body: unknown) => {
  const calls: { url: string; init: Parameters<FetchImpl>[1] }[] = [];
  const fetchImpl: FetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: status < 300, status, json: async () => body, headers: { get: () => null } };
  };
  return { calls, api: createClientApi({ baseUrl: BASE, getToken: async () => "jeton", fetchImpl }) };
};
const P = { address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606 };
const QUOTE = {
  quoteId: "q-1",
  expiresAt: "2026-12-16T10:10:00.000Z",
  requiresDevis: false,
  reason: null,
  price: { totalCents: 7600, currency: "EUR", horsForfait: false, breakdown: [{ code: "base", label: "Forfait", amountCents: 7600 }] },
  route: null,
  when: { mode: "now", departureAt: "2026-12-16T10:15:00.000Z", immediate: true },
  depart: { address: "Adresse du serveur A, 75001 Paris", lat: 48.85, lng: 2.35 },
  arrivee: { address: "Adresse du serveur B, 75002 Paris", lat: 48.86, lng: 2.34 },
  deferredHold: false,
};

describe("devis par références", () => {
  it("n'envoie que placeId / reverseId / shortcutId, jamais d'adresse ni de coordonnées", async () => {
    const m = mock(200, QUOTE);
    await endpoints(m.api).quote({ ...P, ref: { reverseId: "5b1f0c2e-aaaa-4bbb-8ccc-0123456789ab" } }, { ...P, ref: { shortcutId: "orly" } }, { mode: "now" });
    const body = JSON.parse(m.calls[0]!.init.body!);
    expect(body.depart).toEqual({ reverseId: "5b1f0c2e-aaaa-4bbb-8ccc-0123456789ab" });
    expect(body.arrivee).toEqual({ shortcutId: "orly" });
    expect(JSON.stringify(body)).not.toMatch(/Rivoli|48\.85|lat|lng|address/);
  });
  it("point sans référence : refusé avant tout appel (invalid_address)", async () => {
    const m = mock(200, QUOTE);
    await expect(endpoints(m.api).quote(P, { ...P, ref: { placeId: "ChIJ1" } }, { mode: "now" })).rejects.toMatchObject({ code: "invalid_address" });
    expect(m.calls).toHaveLength(0);
  });
  it("référence au format suspect : refusée", () => {
    expect(readPlaceRef({ placeId: "a b" })).toBeUndefined();
    expect(readPlaceRef({ placeId: "ChIJ1", address: "x" })).toEqual({ placeId: "ChIJ1" });
    expect(readPlaceRef(null)).toBeUndefined();
  });
  it("le devis expose l'adresse et les coordonnées du serveur", () => {
    const q = parseQuote(QUOTE);
    expect(q.depart).toEqual(QUOTE.depart);
    expect(q.arrivee?.address).toMatch(/serveur B/);
    expect(parseQuote({ ...QUOTE, depart: undefined, arrivee: undefined }).depart).toBeNull();
  });
  it("les raccourcis portent leur shortcutId", () => {
    const a = shortcutAction(findShortcut("cdg")!);
    expect(a.type === "search" && a.destination.ref).toEqual({ shortcutId: "cdg" });
  });
  it("détails d'un lieu : placeId conservé comme référence", async () => {
    const m = mock(200, { place: { placeId: "ChIJabc", name: "Rivoli", ...P } });
    expect((await endpoints(m.api).placeDetails("ChIJabc", "tok12345678")).ref).toEqual({ placeId: "ChIJabc" });
  });
});

describe("adresses récentes", () => {
  it("garde placeId et shortcutId, jamais reverseId (expire en 1 h)", () => {
    let list = addRecent([], { ...P, ref: { placeId: "ChIJ1" } });
    list = addRecent(list, { ...P, address: "2 Rue X, 75002 Paris", ref: { reverseId: "5b1f0c2e-aaaa-4bbb-8ccc-0123456789ab" } });
    list = addRecent(list, { ...P, address: "3 Rue Y, 75003 Paris", ref: { shortcutId: "cdg" } });
    const back = parseRecents(serializeRecents(list));
    expect(back.map((p) => p.ref)).toEqual([{ shortcutId: "cdg" }, undefined, { placeId: "ChIJ1" }]);
  });
  it("ancien enregistrement sans référence : relu sans erreur, sans ref", () => {
    expect(parseRecents(JSON.stringify([P]))[0]).toEqual(P);
    expect(parseRecents(JSON.stringify([{ ...P, ref: { placeId: "<script>" } }]))[0]).toEqual(P);
  });
});

describe("nouveaux codes d'erreur", () => {
  const e = (status: number, code: string) => new ClientApiError(status, code, "");
  it("messages courts en français", () => {
    expect(describeApiError(e(503, "maps_unavailable"))).toBe("Recherche d'adresse indisponible, réessayez.");
    expect(describeApiError(e(429, "daily_limit"))).toMatch(/aujourd'hui/);
    expect(describeApiError(e(503, "payment_unavailable"))).toMatch(/Paiement indisponible/);
    expect(describeApiError(e(409, "phone_not_verified"))).toMatch(/téléphone/);
    expect(describeApiError(e(400, "invalid_address"))).toMatch(/Adresse invalide/);
    expect(describeApiError(e(429, "rate_limited"))).toMatch(/Trop de demandes/);
  });
});
