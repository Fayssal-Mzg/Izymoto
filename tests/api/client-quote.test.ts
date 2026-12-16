// Lot M4a (SENSIBLE) : configuration, recherche d'adresses, devis de l'appli Client.
// Google (Places, Routes) simulé par interception de fetch ; émulateurs Firestore/Auth demo-izymoto.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calculerPrixCourse } from "@/lib/pricing";
import { GET as getConfig } from "@/app/api/client/config/route";
import { POST as autocompleteRoute } from "@/app/api/client/places/autocomplete/route";
import { GET as reverseRoute } from "@/app/api/client/places/reverse/route";
import { SHORTCUTS } from "@/lib/client/shortcuts";
import { identifierZone } from "@/lib/pricing";
import { coordsMatchZone } from "@/lib/client/zoneGeo";
import { POST as detailsRoute } from "@/app/api/client/places/details/route";
import { POST as quoteRoute } from "@/app/api/client/quote/route";
import { GET as adminGet, PUT as adminPut } from "@/app/api/admin/settings/pricing/route";
import { resetMapsCachesForTests } from "@/lib/client/mapsCache";
import { resetPricingConfigCache } from "@/lib/client/pricingConfig";
import { resetRateMemoryForTests } from "@/lib/client/rateLimit";
import { computeClientPrice } from "@/lib/client/quote";
import { DEFAULT_PRICING_CONFIG } from "@/lib/client/pricingConfig";
import { futureParisDate, jsonRequest, resetEmulators } from "./helpers";
import { db, installGoogleMock, mkClient, PLACES, POLY, registerPlace, routesOk, seedDriver, warmPlacesCache, type TestClient } from "./client-helpers";

let google: ReturnType<typeof installGoogleMock>;
let routesHandler: Parameters<typeof installGoogleMock>[0];

beforeEach(async () => {
  await resetEmulators();
  resetPricingConfigCache();
  resetMapsCachesForTests();
  resetRateMemoryForTests();
  process.env.GOOGLE_ROUTES_API_KEY = "cle-routes-factice";
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "cle-maps-factice";
  routesHandler = () => routesOk();
  google = installGoogleMock((c, i) => routesHandler(c, i));
});
afterEach(() => {
  google.restore();
  delete process.env.GOOGLE_ROUTES_API_KEY;
  delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
  vi.restoreAllMocks();
});

const call = (route: (r: Request) => Promise<Response>, token: string | undefined, body?: unknown, method = "POST") =>
  route(jsonRequest("/api/client/x", { token, body, method }));
const quote = (c: TestClient, body: unknown) => call(quoteRoute as any, c.token, body);
const later = (date: string) => ({ mode: "later", at: date });
const day = futureParisDate([1, 2, 3, 4], "14:00");
const body = (depart: any, arrivee: any, when: any = later(day), extra: object = {}) => ({ depart, arrivee, when, ...extra });

describe("authentification et comptes exclus", () => {
  it("sans jeton ou jeton invalide -> 401 unauthenticated, partout", async () => {
    for (const route of [getConfig, autocompleteRoute, detailsRoute, quoteRoute]) {
      for (const token of [undefined, "jeton.invalide"]) {
        const res = await (route as any)(jsonRequest("/api/client/x", { token, method: route === getConfig ? "GET" : "POST", body: route === getConfig ? undefined : {} }));
        expect(res.status).toBe(401);
        expect((await res.json()).code).toBe("unauthenticated");
      }
    }
  });
  it("administrateur -> 403 not_client", async () => {
    const a = await mkClient("admin", { isAdmin: true });
    const res = await call(getConfig as any, a.token, undefined, "GET");
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("not_client");
  });
  it.each(["active", "pending", "suspended"])("fiche chauffeur %s -> 403 not_client", async (status) => {
    const d = await mkClient("drv");
    await seedDriver(d.uid, { status });
    expect((await call(quoteRoute as any, d.token, body(PLACES.rivoli, PLACES.orly))).status).toBe(403);
  });
  it.each(["rejected", "deleted"])("candidat %s peut être client (D-030)", async (status) => {
    const d = await mkClient("drv2");
    await seedDriver(d.uid, { status });
    expect((await call(getConfig as any, d.token, undefined, "GET")).status).toBe(200);
  });
  it("l'identité vient du jeton : un uid dans le corps ou l'en-tête est ignoré", async () => {
    const c = await mkClient("c");
    const other = await mkClient("other");
    const res = await quoteRoute(jsonRequest("/api/client/quote", { token: c.token, body: { ...body(PLACES.rivoli, PLACES.orly), uid: other.uid, userId: other.uid }, headers: { "x-user-id": other.uid } }));
    expect(res.status).toBe(200);
    const q = (await db().collection("clientQuotes").doc((await res.json()).quoteId).get()).data()!;
    expect(q.uid).toBe(c.uid);
  });
});

describe("configuration", () => {
  it("valeurs par défaut si settings/pricing est absent, sans la part chauffeur", async () => {
    const c = await mkClient("c");
    const j = await (await call(getConfig as any, c.token, undefined, "GET")).json();
    expect(j.priority).toEqual({ enabled: true, amountCents: 2000 });
    expect(j.cancellation).toMatchObject({ immediateFreeMinutes: 5, immediateFeeCents: 1000, scheduledFreeHoursBefore: 1, scheduledFeePercent: 50, noShowWaitMinutes: 10, noShowFeePercent: 50, noShowMinFeeCents: 1000 });
    expect(j.longDistanceKm).toBe(80);
    expect(j.ratings.windowSize).toBe(50);
    expect(JSON.stringify(j)).not.toContain("driverFeeShareRate");
  });
  it("valeur corrompue -> défaut champ par champ", async () => {
    await db().collection("settings").doc("pricing").set({ priority: { amountCents: -5, enabled: false }, longDistanceKm: "x", cancellation: { immediateFeeCents: 1500 } });
    const c = await mkClient("c");
    const j = await (await call(getConfig as any, c.token, undefined, "GET")).json();
    expect(j.priority).toEqual({ enabled: false, amountCents: 2000 });
    expect(j.longDistanceKm).toBe(80);
    expect(j.cancellation.immediateFeeCents).toBe(1500);
  });
  it("écriture : refusée à un client (403) et sans jeton (401) ; admin accepté, borné, journalisé", async () => {
    const c = await mkClient("c");
    const admin = await mkClient("adm", { isAdmin: true });
    const put = (token: string | undefined, b: unknown) => adminPut(jsonRequest("/api/admin/settings/pricing", { method: "PUT", token, body: b }));
    expect((await put(undefined, { longDistanceKm: 100 })).status).toBe(401);
    expect((await put(c.token, { longDistanceKm: 100 })).status).toBe(403);
    expect((await adminGet(jsonRequest("/api/admin/settings/pricing", { method: "GET", token: c.token }))).status).toBe(403);
    expect((await put(admin.token, { longDistanceKm: 9999 })).status).toBe(400);
    expect((await put(admin.token, { inconnu: 1 })).status).toBe(400);
    expect((await put(admin.token, { priority: { amountCents: 0.5 } })).status).toBe(400);
    const ok = await put(admin.token, { priority: { amountCents: 3000 }, longDistanceKm: 120 });
    expect(ok.status).toBe(200);
    const j = await (await call(getConfig as any, c.token, undefined, "GET")).json();
    expect(j.priority.amountCents).toBe(3000);
    expect(j.priority.enabled).toBe(true);
    expect(j.longDistanceKm).toBe(120);
    const logs = (await db().collection("auditLogs").where("action", "==", "settings.pricing").get()).docs.map((d) => d.data());
    expect(logs).toHaveLength(1);
    expect(logs[0].actorUid).toBe(admin.uid);
  });
});

describe("recherche d'adresses (clé jamais dans l'appli)", () => {
  const AUTO = { suggestions: [
    { placePrediction: { placeId: "ChIJabcdefghij1", text: { text: "12 Rue de Rivoli, 75004 Paris, France" }, structuredFormat: { mainText: { text: "12 Rue de Rivoli" }, secondaryText: { text: "75004 Paris, France" } } } },
    { placePrediction: { placeId: "bad id", text: { text: "x" } } },
  ] };
  it("autocomplétion : requête Places New avec clé serveur, biais Île-de-France, jeton de session", async () => {
    routesHandler = () => new Response(JSON.stringify(AUTO), { status: 200 });
    const c = await mkClient("c");
    const res = await call(autocompleteRoute as any, c.token, { input: "12 rue de riv", sessionToken: "session-abcdef12", near: { lat: 48.9, lng: 2.4 } });
    expect(res.status).toBe(200);
    expect((await res.json()).suggestions).toEqual([{ placeId: "ChIJabcdefghij1", primaryText: "12 Rue de Rivoli", secondaryText: "75004 Paris, France", description: "12 Rue de Rivoli, 75004 Paris, France" }]);
    const g = google.calls[0];
    expect(g.url).toBe("https://places.googleapis.com/v1/places:autocomplete");
    expect((g.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("cle-maps-factice");
    expect(g.body).toMatchObject({ sessionToken: "session-abcdef12", languageCode: "fr", includedRegionCodes: ["fr"] });
    expect(g.body.locationBias.circle).toMatchObject({ center: { latitude: 48.9, longitude: 2.4 }, radius: 50000 });
  });
  it("la clé n'apparaît jamais dans la réponse", async () => {
    routesHandler = () => new Response(JSON.stringify(AUTO), { status: 200 });
    const c = await mkClient("c");
    const res = await call(autocompleteRoute as any, c.token, { input: "12 rue", sessionToken: "session-abcdef12" });
    expect(JSON.stringify(await res.json())).not.toContain("cle-maps-factice");
  });
  it("à défaut de GOOGLE_MAPS_SERVER_API_KEY, GOOGLE_ROUTES_API_KEY est utilisée", async () => {
    delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
    routesHandler = () => new Response(JSON.stringify(AUTO), { status: 200 });
    const c = await mkClient("c");
    await call(autocompleteRoute as any, c.token, { input: "12 rue", sessionToken: "session-abcdef12" });
    expect((google.calls[0].init.headers as Record<string, string>)["x-goog-api-key"]).toBe("cle-routes-factice");
  });
  it("aucune clé -> 503 maps_unavailable, aucun appel", async () => {
    delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
    delete process.env.GOOGLE_ROUTES_API_KEY;
    const c = await mkClient("c");
    const res = await call(autocompleteRoute as any, c.token, { input: "12 rue", sessionToken: "session-abcdef12" });
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("maps_unavailable");
    expect(google.calls).toHaveLength(0);
  });
  it("Google en échec -> 502 maps_failed", async () => {
    routesHandler = () => new Response("{}", { status: 500 });
    const c = await mkClient("c");
    const res = await call(autocompleteRoute as any, c.token, { input: "12 rue", sessionToken: "session-abcdef12" });
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("maps_failed");
  });
  it.each([
    [{ input: "a", sessionToken: "session-abcdef12" }],
    [{ input: "12 rue", sessionToken: "x" }],
    [{ input: "12 rue", sessionToken: "session-abcdef12", near: { lat: 999, lng: 0 } }],
    [{ input: "x".repeat(201), sessionToken: "session-abcdef12" }],
    [{}],
  ])("entrée invalide %j -> 400, aucun appel Google", async (b) => {
    const c = await mkClient("c");
    expect((await call(autocompleteRoute as any, c.token, b)).status).toBe(400);
    expect(google.calls).toHaveLength(0);
  });
  it("détails : adresse normalisée (code postal, sans « France »), coordonnées", async () => {
    routesHandler = () => new Response(JSON.stringify({
      id: "ChIJabcdefghij1", displayName: { text: "12 Rue de Rivoli" }, formattedAddress: "12 Rue de Rivoli, 75004 Paris, France",
      location: { latitude: 48.8556, longitude: 2.3606 }, addressComponents: [{ longText: "75004", types: ["postal_code"] }],
    }), { status: 200 });
    const c = await mkClient("c");
    const res = await call(detailsRoute as any, c.token, { placeId: "ChIJabcdefghij1", sessionToken: "session-abcdef12" });
    expect(res.status).toBe(200);
    expect((await res.json()).place).toEqual({ placeId: "ChIJabcdefghij1", name: "12 Rue de Rivoli", address: "12 Rue de Rivoli, 75004 Paris", lat: 48.8556, lng: 2.3606, postalCode: "75004" });
    expect(google.calls[0].url).toContain("sessionToken=session-abcdef12");
  });
  it("détails : code postal ajouté depuis les composants s'il manque dans l'adresse", async () => {
    routesHandler = () => new Response(JSON.stringify({
      displayName: { text: "Gare" }, formattedAddress: "Place Louis-Armand, Paris, France", location: { latitude: 48.84, longitude: 2.37 },
      addressComponents: [{ longText: "75012", types: ["postal_code"] }],
    }), { status: 200 });
    const c = await mkClient("c");
    const j = await (await call(detailsRoute as any, c.token, { placeId: "ChIJabcdefghij1", sessionToken: "session-abcdef12" })).json();
    expect(j.place.address).toBe("Place Louis-Armand, 75012 Paris");
  });
  it("détails : lieu inconnu -> 404 place_not_found ; placeId invalide -> 400", async () => {
    routesHandler = () => new Response("{}", { status: 404 });
    const c = await mkClient("c");
    expect((await call(detailsRoute as any, c.token, { placeId: "ChIJabcdefghij1", sessionToken: "session-abcdef12" })).status).toBe(404);
    expect((await call(detailsRoute as any, c.token, { placeId: "../x", sessionToken: "session-abcdef12" })).status).toBe(400);
  });
  it("limite de débit : au-delà de 60 requêtes par minute -> 429 avec Retry-After", async () => {
    routesHandler = () => new Response(JSON.stringify(AUTO), { status: 200 });
    const c = await mkClient("c");
    let last: Response | null = null;
    for (let i = 0; i < 61; i++) last = await call(autocompleteRoute as any, c.token, { input: "12 rue", sessionToken: "session-abcdef12" });
    expect(last!.status).toBe(429);
    expect((await last!.json()).code).toBe("rate_limited");
    expect(Number(last!.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
});

describe("devis : parité avec le site sur une grille", () => {
  // Chaque ligne : départ, arrivée, jour/heure ; prix attendu = calculerPrixCourse du site.
  const nextWeekend = futureParisDate([6], "10:00");
  const nextSunday = futureParisDate([0], "21:30");
  const night = futureParisDate([2], "23:30");
  const evening = futureParisDate([3], "06:30");
  const grid: Array<[string, any, any, string]> = [
    ["Paris → Orly", PLACES.rivoli, PLACES.orly, day],
    ["Paris → CDG", PLACES.rivoli, PLACES.cdg, day],
    ["Paris → La Défense", PLACES.rivoli, PLACES.defense, day],
    ["Paris → Paris", PLACES.gareNord, PLACES.paris15, day],
    ["Paris → Disneyland", PLACES.rivoli, PLACES.disney, day],
    ["CDG → Orly", PLACES.cdg, PLACES.orly, day],
    ["Beauvais → Paris", PLACES.beauvais, PLACES.rivoli, day],
    ["Paris → Orly samedi", PLACES.rivoli, PLACES.orly, nextWeekend],
    ["Paris → CDG dimanche soir", PLACES.rivoli, PLACES.cdg, nextSunday],
    ["Paris → Orly nuit", PLACES.rivoli, PLACES.orly, night],
    ["Paris → Orly 6h30", PLACES.rivoli, PLACES.orly, evening],
  ];
  it.each(grid)("%s : même prix que le site", async (_n, from, to, date) => {
    const c = await mkClient("c");
    const res = await quote(c, body(from, to, later(date)));
    expect(res.status).toBe(200);
    const j = await res.json();
    const site = calculerPrixCourse({ depart: from.address, arrivee: to.address, distanceKm: null, reservationDate: date, prioriteReservation: false });
    expect(j.price.totalCents).toBe(site.totalCents);
    expect(j.price.horsForfait).toBe(false);
    // Le détail somme au total.
    expect(j.price.breakdown.reduce((a: number, l: any) => a + l.amountCents, 0)).toBe(j.price.totalCents);
    expect(j.route.polyline).toBe(POLY);
    expect(j.requiresDevis).toBe(false);
    expect(j.expiresAt).toBeTruthy();
  });
  it("hors forfait : même formule que le site avec la distance routière du serveur (20 km -> 90 €)", async () => {
    const c = await mkClient("c");
    const j = await (await quote(c, body(PLACES.versailles, PLACES.nanterre))).json();
    const site = calculerPrixCourse({ depart: PLACES.versailles.address, arrivee: PLACES.nanterre.address, distanceKm: 20, reservationDate: day, prioriteReservation: false });
    expect(site.horsForfait).toBe(true);
    expect(j.price.totalCents).toBe(site.totalCents);
    expect(j.price.totalCents).toBe(9000);
    expect(j.price.horsForfait).toBe(true);
    expect(google.calls[0].url).toContain("routes.googleapis.com");
    const stored = (await db().collection("clientQuotes").doc(j.quoteId).get()).data()!;
    expect(stored.distanceKm).toBe(20);
  });
  it("« maintenant » : supplément priorité (20 €) + réservation tardive, comme le site avec priorité", async () => {
    const c = await mkClient("c");
    const j = await (await quote(c, body(PLACES.rivoli, PLACES.orly, { mode: "now" }))).json();
    expect(j.when.immediate).toBe(true);
    const site = calculerPrixCourse({ depart: PLACES.rivoli.address, arrivee: PLACES.orly.address, distanceKm: null, reservationDate: new Date(j.when.departureAt), prioriteReservation: true }, new Date(Date.now()));
    expect(j.price.totalCents).toBe(site.totalCents);
    expect(j.price.breakdown.find((l: any) => l.code === "priority").amountCents).toBe(2000);
  });
  it("priorité désactivée ou montant modifié dans settings/pricing : appliqué par le serveur", async () => {
    const c = await mkClient("c");
    await db().collection("settings").doc("pricing").set({ priority: { enabled: true, amountCents: 3500 } });
    let j = await (await quote(c, body(PLACES.rivoli, PLACES.orly, { mode: "now" }))).json();
    expect(j.price.breakdown.find((l: any) => l.code === "priority").amountCents).toBe(3500);
    resetPricingConfigCache();
    await db().collection("settings").doc("pricing").set({ priority: { enabled: false } });
    j = await (await quote(c, body(PLACES.rivoli, PLACES.orly, { mode: "now" }))).json();
    expect(j.price.breakdown.find((l: any) => l.code === "priority")).toBeUndefined();
  });
  it("fonction de prix : supplément du site (20 €) égal au supplément par défaut", () => {
    const now = new Date();
    const dep = new Date(now.getTime() + 20 * 60_000);
    const mine = computeClientPrice({ depart: PLACES.rivoli.address, arrivee: PLACES.orly.address, distanceKm: null, departureAt: dep }, DEFAULT_PRICING_CONFIG, now);
    const site = calculerPrixCourse({ depart: PLACES.rivoli.address, arrivee: PLACES.orly.address, distanceKm: null, reservationDate: dep, prioriteReservation: true }, now);
    expect(mine.totalCents).toBe(site.totalCents);
  });
});

describe("devis : cas particuliers et refus", () => {
  it("longue distance (≥ seuil) -> requiresDevis, sans prix ni quoteId", async () => {
    routesHandler = () => routesOk(95000, "5400s");
    const c = await mkClient("c");
    const j = await (await quote(c, body(PLACES.versailles, PLACES.nanterre))).json();
    expect(j).toMatchObject({ requiresDevis: true, reason: "long_distance", price: null, quoteId: null });
  });
  it("seuil paramétrable", async () => {
    await db().collection("settings").doc("pricing").set({ longDistanceKm: 15 });
    const c = await mkClient("c");
    expect((await (await quote(c, body(PLACES.versailles, PLACES.nanterre))).json()).reason).toBe("long_distance");
  });
  it("mise à disposition -> requiresDevis, aucun appel Routes", async () => {
    const c = await mkClient("c");
    const j = await (await quote(c, body(PLACES.rivoli, PLACES.orly, later(day), { service: "mise_a_disposition" }))).json();
    expect(j).toMatchObject({ requiresDevis: true, reason: "mise_a_disposition", quoteId: null });
    expect(google.calls).toHaveLength(0);
  });
  it("forfait sans clé Routes : prix ferme, route null ; hors forfait -> 503 routes_unavailable", async () => {
    warmPlacesCache();
    delete process.env.GOOGLE_ROUTES_API_KEY;
    delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
    const c = await mkClient("c");
    const ok = await (await quote(c, body(PLACES.rivoli, PLACES.orly))).json();
    expect(ok.price.totalCents).toBe(7600);
    expect(ok.route).toBeNull();
    const res = await quote(c, body(PLACES.versailles, PLACES.nanterre));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("routes_unavailable");
  });
  it("hors forfait avec Routes en échec -> 502 routes_failed", async () => {
    routesHandler = () => new Response("{}", { status: 500 });
    const c = await mkClient("c");
    const res = await quote(c, body(PLACES.versailles, PLACES.nanterre));
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("routes_failed");
  });
  it("adresse incohérente avec sa position (forfait Orly annoncé, coordonnées à Roissy) -> 400 address_mismatch", async () => {
    const c = await mkClient("c");
    const res = await quote(c, body(PLACES.rivoli, registerPlace("orlyroissy", { ...PLACES.orly, lat: PLACES.cdg.lat, lng: PLACES.cdg.lng })));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("address_mismatch");
  });
  it("adresse sans code postal -> 400 address_incomplete ; départ = arrivée -> 400 same_address", async () => {
    const c = await mkClient("c");
    let res = await quote(c, body(registerPlace("sanscp", { ...PLACES.rivoli, address: "Rue de Rivoli, Paris" }), PLACES.orly));
    expect((await res.json()).code).toBe("address_incomplete");
    res = await quote(c, body(PLACES.rivoli, PLACES.rivoli));
    expect((await res.json()).code).toBe("same_address");
  });
  it("distance absurde (> 250 km) -> 400 distance_invalid", async () => {
    const c = await mkClient("c");
    const res = await quote(c, body(PLACES.rivoli, registerPlace("lyon", { address: "Place Bellecour, 69002 Lyon", lat: 45.757, lng: 4.832 })));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("distance_invalid");
  });
  it("dates : passée, trop proche, trop lointaine, invalide", async () => {
    const c = await mkClient("c");
    const code = async (when: any) => (await (await quote(c, body(PLACES.rivoli, PLACES.orly, when))).json()).code;
    expect(await code(later("2020-01-01T10:00"))).toBe("date_in_past");
    expect(await code(later(new Date(Date.now() + 5 * 60_000).toISOString()))).toBe("date_too_soon");
    expect(await code(later(new Date(Date.now() + 400 * 86400_000).toISOString()))).toBe("date_too_far");
    expect(await code(later("pas une date"))).toBe("invalid_date");
    expect(await code({ mode: "plus tard" })).toBe("invalid_request");
  });
  it("départ ≥ 5 jours : deferredHold vrai", async () => {
    const c = await mkClient("c");
    expect((await (await quote(c, body(PLACES.rivoli, PLACES.orly, later(futureParisDate([1, 2, 3], "14:00", 12))))).json()).deferredHold).toBe(true);
    expect((await (await quote(c, body(PLACES.rivoli, PLACES.orly, later(new Date(Date.now() + 26 * 3600_000).toISOString())))).json()).deferredHold).toBe(false);
  });
  it("un montant envoyé par l'appli est ignoré", async () => {
    const c = await mkClient("c");
    const j = await (await quote(c, { ...body(PLACES.rivoli, PLACES.orly), price: 1, totalCents: 1, prix: 0.01, amount: 1 })).json();
    expect(j.price.totalCents).toBe(7600);
  });
  it("corps invalides -> 400", async () => {
    const c = await mkClient("c");
    for (const b of [null, [], {}, { depart: PLACES.rivoli }, body({ address: "", lat: 1, lng: 1 }, PLACES.orly), body({ address: "x 75001", lat: 1, lng: 1 }, PLACES.orly), body({ placeId: 12 }, PLACES.orly)]) {
      expect((await quote(c, b)).status, JSON.stringify(b)).toBe(400);
    }
  });
});

describe("géocodage inverse et raccourcis", () => {
  const geo = (over: object = {}) =>
    new Response(JSON.stringify({ status: "OK", results: [{ address_components: [
      { long_name: "10", types: ["street_number"] }, { long_name: "Rue de Rivoli", types: ["route"] },
      { long_name: "Paris", types: ["locality"] }, { long_name: "75001", types: ["postal_code"] }],
      geometry: { location: { lat: 48.8556, lng: 2.3606 } }, ...over }] }), { status: 200 });
  const rev = (c: TestClient | null, qs: string) => reverseRoute(jsonRequest("/api/client/places/reverse" + qs, { method: "GET", token: c?.token }));
  it("renvoie une adresse au format du devis, acceptée par le devis", async () => {
    routesHandler = () => geo();
    const c = await mkClient("c");
    const res = await rev(c, "?lat=48.8556&lng=2.3606");
    expect(res.status).toBe(200);
    const { place } = await res.json();
    expect(place).toEqual({ address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606, postalCode: "75001", city: "Paris", reverseId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    const q = await quote(c, body({ reverseId: place.reverseId }, PLACES.orly));
    expect(q.status).toBe(200);
    expect((await q.json()).depart).toEqual({ address: place.address, lat: place.lat, lng: place.lng });
    // Identifiant d'un autre compte : refusé.
    const other = await mkClient("o");
    expect((await quote(other, body({ reverseId: place.reverseId }, PLACES.orly))).status).toBe(400);
  });
  it("sans jeton 401 ; position invalide 400 ; hors Île-de-France 404 ; sans clé 503", async () => {
    routesHandler = () => geo();
    const c = await mkClient("c");
    expect((await rev(null, "?lat=48&lng=2")).status).toBe(401);
    expect((await rev(c, "?lat=abc&lng=2")).status).toBe(400);
    expect((await rev(c, "")).status).toBe(400);
    const far = await rev(c, "?lat=45.75&lng=4.83");
    expect(far.status).toBe(404);
    expect((await far.json()).code).toBe("out_of_area");
    delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
    delete process.env.GOOGLE_ROUTES_API_KEY;
    expect((await rev(c, "?lat=48.85&lng=2.35")).status).toBe(503);
  });
  it("résultat sans code postal ou hors Île-de-France ignoré -> 404 place_not_found", async () => {
    routesHandler = () => geo({ address_components: [{ long_name: "Rue X", types: ["route"] }, { long_name: "Lyon", types: ["locality"] }, { long_name: "69002", types: ["postal_code"] }] });
    const c = await mkClient("c");
    expect((await (await rev(c, "?lat=48.85&lng=2.35")).json()).code).toBe("place_not_found");
  });
  it("les raccourcis (CDG, Orly, gares) passent la cohérence adresse / coordonnées et sont dans la configuration", async () => {
    expect(SHORTCUTS.length).toBe(10);
    for (const s of SHORTCUTS) {
      const zone = identifierZone(s.address);
      expect(zone, s.name).not.toBeNull();
      expect(coordsMatchZone(zone!, s), s.name).toBe(true);
    }
    const c = await mkClient("c");
    const j = await (await call(getConfig as any, c.token, undefined, "GET")).json();
    expect(j.shortcuts.map((s: any) => s.id)).toEqual(expect.arrayContaining(["cdg", "orly", "gare-du-nord", "gare-de-lyon"]));
    for (const s of j.shortcuts) expect((await quote(c, body({ shortcutId: s.id }, PLACES.rivoli.address === s.address ? PLACES.orly : PLACES.rivoli))).status, s.name).toBe(200);
  });
});

describe("cache Google (budget D-034)", () => {
  const geo = () =>
    new Response(JSON.stringify({ status: "OK", results: [{ address_components: [
      { long_name: "10", types: ["street_number"] }, { long_name: "Rue de Rivoli", types: ["route"] },
      { long_name: "Paris", types: ["locality"] }, { long_name: "75001", types: ["postal_code"] }],
      geometry: { location: { lat: 48.8556, lng: 2.3606 } } }] }), { status: 200 });
  it("itinéraire : même couple départ / arrivée = un seul appel Routes ; détails d'un lieu = un seul appel Places", async () => {
    const c = await mkClient("c");
    await quote(c, body(PLACES.versailles, PLACES.nanterre));
    await quote(c, body(PLACES.versailles, PLACES.nanterre));
    expect(google.calls.filter((x: any) => x.url.includes("routes.googleapis")).length).toBe(1);
    routesHandler = (cl) => cl.url.includes("places/") ? new Response(JSON.stringify({ id: "ChIJabcdefghij1", displayName: { text: "X" }, formattedAddress: "1 Rue A, 75001 Paris, France", location: { latitude: 48.86, longitude: 2.34 } }), { status: 200 }) : routesOk();
    for (let i = 0; i < 2; i++) expect((await call(detailsRoute as any, c.token, { placeId: "ChIJabcdefghij1", sessionToken: "session-abcdef12" })).status).toBe(200);
    expect(google.calls.filter((x: any) => x.url.includes("places.googleapis")).length).toBe(1);
  });
  it("géocodage inverse : deux positions à moins de 25 m = un seul appel Google", async () => {
    routesHandler = () => geo();
    const c = await mkClient("c");
    expect((await reverseRoute(jsonRequest("/api/client/places/reverse?lat=48.85555&lng=2.36058", { method: "GET", token: c.token }))).status).toBe(200);
    expect((await reverseRoute(jsonRequest("/api/client/places/reverse?lat=48.85562&lng=2.36062", { method: "GET", token: c.token }))).status).toBe(200);
    expect(google.calls.filter((x: any) => String(x.url).includes("geocode")).length).toBe(1);
  });
});
