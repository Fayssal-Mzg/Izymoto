// QA du lot M3 : tests hostiles sur les fonctions pures. Les cas marqués « corrigé »
// étaient des `it.fails` (bugs constatés) : les correctifs sont dans le tour de corrections n°1.
import { describe, expect, it } from "vitest";
import {
  availableOptions,
  formatRideDate,
  hydrateActiveRide,
  hydrateHistoryRide,
  hydratePoolRide,
  mergeDriverRides,
  toDate,
  type ActiveRide,
  type HistoryRide,
} from "../src/rides";
import { filterHidden, hideRide, HIDDEN_MAX_ENTRIES, parseHidden, purgeHidden } from "../src/hiddenRides";
import { createVerificationTracker, readChallenge, notificationType, VERIFY_WINDOW_MS } from "../src/pushVerify";
import { googleMapsUrl, navigationTarget, wazeUrl } from "../src/navigation";
import { pathFromNotificationData } from "../src/deepLinks";
import { nonProductionConfigProblems } from "../../../apps/chauffeur/config-guard";

const CH = "A".repeat(43);
const CH2 = "b".repeat(43);

describe("actions proposées : statuts inattendus", () => {
  it("statut inconnu, casse différente, espaces, undefined : aucune action", () => {
    for (const s of ["ASSIGNED", " assigned", "assigned ", "In_Progress", "in-progress", "awaiting_driver", "x".repeat(10_000), undefined as unknown as string]) {
      expect(availableOptions("active", s)).toEqual([]);
    }
  });
  it("jamais « accept » pour une course déjà à moi, jamais « start » depuis le pool", () => {
    for (const s of [null, "", "assigned", "in_progress", "weird"]) {
      expect(availableOptions("active", s)).not.toContain("accept");
      expect(availableOptions("pool", s)).not.toContain("start");
      expect(availableOptions("pool", s)).not.toContain("complete");
      expect(availableOptions("pool", s)).not.toContain("release");
    }
  });
  it("document sans champs : course à moi sans statut -> aucune action", () => {
    const r = hydrateActiveRide("abc", {});
    expect(r.status).toBe("");
    expect(availableOptions("active", r.status)).toEqual([]);
    expect(navigationTarget(r)).toBeNull();
  });
  it("hydratation de données hostiles : types faux ignorés, jamais d'exception", () => {
    for (const bad of [null, undefined, 42, "x", [], { prix: "12", distance: NaN, driverShareCents: Infinity, depart: 5, reservationDate: "2026-01-01" }]) {
      expect(() => hydratePoolRide("id1", bad)).not.toThrow();
      expect(() => hydrateActiveRide("id1", bad)).not.toThrow();
      expect(() => hydrateHistoryRide("id1", bad)).not.toThrow();
    }
    const p = hydratePoolRide("id1", { prix: "12", distance: NaN, driverShareCents: Infinity, prioriteReservation: "true" });
    expect(p).toMatchObject({ prix: 0, distance: null, driverShareCents: null, prioriteReservation: false, reservationDate: null });
  });
  it("le pool n'expose pas les champs personnels même présents dans le document", () => {
    const p = hydratePoolRide("id1", { name: "Jean", phone: "+33600000000", depart: "1 rue X", arrivee: "2 rue Y", email: "a@b.c", userId: "u" });
    expect(Object.keys(p).sort()).toEqual(
      ["arriveeZone", "createdAt", "departZone", "distance", "driverShareCents", "duree", "id", "prioriteReservation", "prix", "reservationDate", "reservationId", "createdAt"].sort().filter((k, i, a) => a.indexOf(k) === i)
    );
    expect(JSON.stringify(p)).not.toMatch(/Jean|3360|rue X|a@b/);
  });
  it("l'historique n'expose ni adresse ni téléphone", () => {
    const h = hydrateHistoryRide("id1", { phone: "+33600000000", depart: "1 rue X", name: "Jean", status: "completed", departZone: "Paris 8e" });
    expect(JSON.stringify(h)).not.toMatch(/3360|rue X|Jean/);
  });
  it("corrigé : { seconds: NaN } donne une date invalide (« Invalid Date · Invalid Date » affiché)", () => {
    expect(toDate({ seconds: NaN })).toBeNull();
  });
  it("corrigé : formatRideDate d'une date invalide ne doit pas afficher « Invalid Date »", () => {
    expect(formatRideDate(toDate({ seconds: NaN }))).not.toContain("Invalid");
  });
});

describe("masquage local : stockage corrompu", () => {
  it("JSON invalide, tableau, null, nombre, chaîne : vide", () => {
    for (const raw of ["{", "[1,2]", "null", "42", '"x"', "true", "", undefined, null, "\u0000", "{'a':1}"]) {
      expect(parseHidden(raw as string)).toEqual({});
    }
  });
  it("valeurs non numériques, identifiants invalides et très grand nombre", () => {
    const raw = JSON.stringify({ ok: 1e308, big: Number.MAX_SAFE_INTEGER, neg: -5, s: "1", n: null, o: {}, a: [], b: true, "a b": 1, "": 1, "../x": 1, ["x".repeat(201)]: 1 });
    expect(Object.keys(parseHidden(raw)).sort()).toEqual(["big", "neg", "ok"]);
  });
  it("1e999 (Infinity au parse) est rejeté", () => {
    expect(parseHidden('{"a":1e999,"b":2}')).toEqual({ b: 2 });
  });
  it("__proto__ dans le stockage ne pollue pas le prototype", () => {
    const out = parseHidden('{"__proto__":{"polluted":1},"a":1}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(out).toEqual({ a: 1 });
    hideRide({}, "__proto__");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it("hideRide refuse les identifiants hostiles et ne mute pas l'entrée", () => {
    const base = { a: 1 };
    for (const id of ["", " ", "a/b", "a b", "a.b", "é", "x".repeat(201), "a\n", "<script>"]) expect(hideRide(base, id, 5)).toBe(base);
    expect(base).toEqual({ a: 1 });
  });
  it("plafond tenu avec un très grand nombre d'entrées, garde les plus récentes", () => {
    let h = {};
    for (let i = 0; i < 1000; i++) h = hideRide(h, `id${i}`, i);
    expect(Object.keys(h)).toHaveLength(HIDDEN_MAX_ENTRIES);
    expect((h as Record<string, number>)["id999"]).toBe(999);
    expect((h as Record<string, number>)["id0"]).toBeUndefined();
  });
  it("purge : liste vide supprime tout (d'où la garde « jamais pendant un chargement »), doublons et inconnus tolérés", () => {
    expect(purgeHidden({ a: 1, b: 2 }, [])).toEqual({});
    expect(purgeHidden({ a: 1, b: 2 }, ["a", "a", "zzz"])).toEqual({ a: 1 });
  });
  it("filterHidden : liste vide, aucun masquage, ordre conservé", () => {
    expect(filterHidden([], { a: 1 })).toEqual([]);
    const l = [{ id: "c" }, { id: "a" }, { id: "b" }];
    expect(filterHidden(l, {})).toEqual(l);
    expect(filterHidden(l, { a: 1 })).toEqual([{ id: "c" }, { id: "b" }]);
  });
  it("corrigé : une offre dont l'id est « constructor » / « toString » est masquée à tort (opérateur `in` sur le prototype)", () => {
    expect(filterHidden([{ id: "constructor" }, { id: "toString" }], {})).toHaveLength(2);
  });
});

describe("push_verify : cas hostiles", () => {
  const T = 1_000_000;
  it("notification push_verify sans 202 préalable : rien à envoyer", () => {
    const t = createVerificationTracker(() => T);
    expect(t.consume({ type: "push_verify", challenge: CH }, "u1")).toBeNull();
    expect(t.isWaiting()).toBe(false);
  });
  it("202 expiré : refusé et attente effacée ; limite exacte acceptée", () => {
    let now = T;
    const t = createVerificationTracker(() => now);
    t.expect("tok", "u1");
    now = T + VERIFY_WINDOW_MS; // limite incluse
    expect(t.consume({ type: "push_verify", challenge: CH }, "u1")).toEqual({ token: "tok", challenge: CH });
    t.expect("tok", "u1");
    now = T + 2 * VERIFY_WINDOW_MS + 1;
    expect(t.consume({ type: "push_verify", challenge: CH }, "u1")).toBeNull();
    expect(t.isWaiting()).toBe(false);
    expect(t.consume({ type: "push_verify", challenge: CH }, "u1")).toBeNull();
  });
  it("défi mal formé : 42 / 44 caractères, caractères interdits, retour ligne final, non-chaîne", () => {
    const bad = ["A".repeat(42), "A".repeat(44), `${"A".repeat(42)}\n`, `${"A".repeat(42)}=`, `${"A".repeat(41)}é`, `${"A".repeat(42)} `, "", 5, null, ["A".repeat(43)], { toString: () => CH }];
    for (const challenge of bad) expect(readChallenge({ type: "push_verify", challenge }), String(challenge)).toBeNull();
    const t = createVerificationTracker(() => T);
    t.expect("tok", "u1");
    for (const challenge of bad) expect(t.consume({ type: "push_verify", challenge }, "u1")).toBeNull();
    expect(t.isWaiting()).toBe(true); // un défi invalide ne consomme pas l'attente
  });
  it("plusieurs 202 : le dernier jeton et la dernière fenêtre comptent, un seul envoi", () => {
    let now = T;
    const t = createVerificationTracker(() => now);
    t.expect("tok1", "u1");
    now += 5 * 60_000;
    t.expect("tok2", "u1");
    now += 5 * 60_000; // 10 min après le 1er, 5 après le 2e
    expect(t.consume({ type: "push_verify", challenge: CH }, "u1")).toEqual({ token: "tok2", challenge: CH });
    expect(t.consume({ type: "push_verify", challenge: CH2 }, "u1")).toBeNull();
  });
  it("même défi rejoué : un seul envoi", () => {
    const t = createVerificationTracker(() => T);
    t.expect("tok", "u1");
    expect(t.consume({ type: "push_verify", challenge: CH }, "u1")).not.toBeNull();
    expect(t.consume({ type: "push_verify", challenge: CH }, "u1")).toBeNull();
  });
  it("changement de compte entre le 202 et la notification : l'attente n'est pas héritée", () => {
    const t = createVerificationTracker(() => T);
    t.expect("tokA", "uidA"); // 202 obtenu avec le compte A
    expect(t.consume({ type: "push_verify", challenge: CH }, "uidB")).toBeNull();
    // L'attente est effacée : même A ne peut plus s'en servir.
    expect(t.consume({ type: "push_verify", challenge: CH }, "uidA")).toBeNull();
    t.expect("tokA", "uidA");
    expect(t.consume({ type: "push_verify", challenge: CH }, "")).toBeNull();
    t.expect("tokA", "uidA");
    t.clear(); // déconnexion
    expect(t.consume({ type: "push_verify", challenge: CH }, "uidA")).toBeNull();
    t.expect("tokA", "uidA");
    expect(t.consume({ type: "push_verify", challenge: CH }, "uidA")).toEqual({ token: "tokA", challenge: CH });
  });
  it("types inconnus et données hostiles : jamais de défi", () => {
    const t = createVerificationTracker(() => T);
    t.expect("tok", "u1");
    for (const d of [null, undefined, "push_verify", 1, [], { type: ["push_verify"], challenge: CH }, { type: "PUSH_VERIFY", challenge: CH }, { type: " push_verify", challenge: CH }, { challenge: CH }, { type: { toString: () => "push_verify" }, challenge: CH }]) {
      expect(t.consume(d, "u1")).toBeNull();
    }
    expect(t.isWaiting()).toBe(true);
  });
  it("notificationType : types non chaîne rejetés", () => {
    expect(notificationType({ type: 1 })).toBeNull();
    expect(notificationType([])).toBeNull();
    expect(notificationType({ type: "x" })).toBe("x");
  });
});

describe("lecture des notifications : navigation", () => {
  it("types inconnus -> accueil", () => {
    for (const type of ["ride_assigned", "RIDE_AVAILABLE", "push_verify", "", undefined, 1, null, ["ride_available"]]) {
      expect(pathFromNotificationData({ type, bookingId: "abc123" })).toBe("/");
    }
  });
  it("bookingId hostile -> accueil, jamais de chemin construit", () => {
    for (const bookingId of ["../admin", "a/b", "a?x=1", "a#x", "a b", "", "x".repeat(201), "%2e%2e", "a\n", "é", 12, null, undefined, {}, ["abc"], "//evil.com", "http://evil.com", "javascript:alert(1)"]) {
      expect(pathFromNotificationData({ type: "ride_available", bookingId }), String(bookingId)).toBe("/");
    }
  });
  it("bookingId valide -> /course/<id>", () => {
    expect(pathFromNotificationData({ type: "ride_available", bookingId: "Ab3_-xyz" })).toBe("/course/Ab3_-xyz");
  });
  it("données non objets -> accueil", () => {
    for (const d of [null, undefined, "x", 5, true]) expect(pathFromNotificationData(d)).toBe("/");
  });
});

describe("URLs d'itinéraire : adresses hostiles", () => {
  const dest = (u: string | null, key: "q" | "destination") => new URL(u as string).searchParams.get(key);
  it("&, #, ?, =, +, %, /, guillemets : restent une valeur de paramètre", () => {
    const a = "Tour Eiffel & Co #3 ? a=b+c 100% \"x\" <y> /z";
    const w = wazeUrl(a) as string;
    const g = googleMapsUrl(a) as string;
    expect(w.startsWith("https://waze.com/ul?q=")).toBe(true);
    expect(new URL(w).hash).toBe("");
    expect(new URL(g).hash).toBe("");
    expect(new URL(w).searchParams.get("navigate")).toBe("yes");
    expect(new URL(g).searchParams.get("travelmode")).toBe("driving");
    expect(new URL(g).searchParams.get("api")).toBe("1");
    expect(dest(w, "q")).toBe(a);
    expect(dest(g, "destination")).toBe(a);
  });
  it("emoji et accents : encodés et restitués", () => {
    const a = "12 rue de l'Église 🏍️ Paris";
    expect(dest(wazeUrl(a), "q")).toBe(a);
    expect(wazeUrl(a)).toMatch(/^[\x20-\x7e]+$/);
  });
  it("vide, espaces, retours ligne, non-chaînes : refusés", () => {
    for (const a of ["", "   ", "\n\t", "\u0000\u0001", null, undefined, 12, {}, []]) {
      expect(wazeUrl(a)).toBeNull();
      expect(googleMapsUrl(a)).toBeNull();
    }
  });
  it("longueur : 300 acceptée, 301 refusée, très longue refusée", () => {
    expect(wazeUrl("a".repeat(300))).not.toBeNull();
    expect(wazeUrl("a".repeat(301))).toBeNull();
    expect(googleMapsUrl("a".repeat(1_000_000))).toBeNull();
  });
  it("faux schéma ou domaine dans l'adresse : l'hôte reste waze.com / google.com", () => {
    for (const a of ["https://evil.com", "//evil.com", "javascript:alert(1)", "@evil.com", "evil.com\\@waze.com"]) {
      expect(new URL(wazeUrl(a) as string).host).toBe("waze.com");
      expect(new URL(googleMapsUrl(a) as string).host).toBe("www.google.com");
    }
  });
  it("injection de paramètres : un seul paramètre q / destination", () => {
    const w = new URL(wazeUrl("x&navigate=no&q=evil") as string);
    expect(w.searchParams.getAll("q")).toEqual(["x&navigate=no&q=evil"]);
    expect(w.searchParams.getAll("navigate")).toEqual(["yes"]);
  });
  it("itinéraire : jamais hors assigned / in_progress, départ puis arrivée", () => {
    for (const status of ["", "completed", "cancelled", "ASSIGNED", "awaiting_driver"]) {
      expect(navigationTarget({ status, depart: "A", arrivee: "B" })).toBeNull();
    }
    expect(navigationTarget({ status: "assigned", depart: "A", arrivee: "B" })).toEqual({ label: "Départ", address: "A" });
    expect(navigationTarget({ status: "in_progress", depart: "A", arrivee: "B" })).toEqual({ label: "Arrivée", address: "B" });
    expect(navigationTarget({ status: "in_progress", depart: "A", arrivee: "" })).toBeNull();
    expect(navigationTarget({ status: "assigned", depart: undefined as unknown as string, arrivee: "B" })).toBeNull();
  });
  it("corrigé : un demi-substitut isolé (UTF-16 invalide) dans l'adresse lève URIError au lieu de renvoyer null / une URL", () => {
    expect(() => wazeUrl("12 rue \uD800 Paris")).not.toThrow();
    expect(() => googleMapsUrl("12 rue \uDC00 Paris")).not.toThrow();
  });
});

describe("mergeDriverRides : cas limites", () => {
  const act = (id: string, status: string, date: number | null): ActiveRide => ({ ...hydrateActiveRide(id, {}), status, reservationDate: date === null ? null : new Date(date) });
  const his = (id: string, date: number | null, created: number | null = null): HistoryRide => ({
    ...hydrateHistoryRide(id, {}),
    reservationDate: date === null ? null : new Date(date),
    createdAt: created === null ? null : new Date(created),
  });
  it("listes vides", () => {
    expect(mergeDriverRides([], [])).toEqual({ active: [], history: [] });
  });
  it("doublon dans l'historique et dans les courses en cours : l'historique écarte celles en cours, ne dédoublonne pas lui-même", () => {
    const m = mergeDriverRides([act("a", "assigned", 1)], [his("a", 5), his("b", 4), his("b", 4)]);
    expect(m.history.map((r) => r.id)).toEqual(["b", "b"]);
  });
  it("en cours (in_progress) d'abord, puis par date croissante ; dates manquantes en dernier", () => {
    const m = mergeDriverRides([act("n", "assigned", null), act("late", "assigned", 300), act("soon", "assigned", 100), act("run", "in_progress", 999)], []);
    expect(m.active.map((r) => r.id)).toEqual(["run", "soon", "late", "n"]);
  });
  it("historique : plus récent d'abord, repli sur createdAt, sans date en dernier", () => {
    const m = mergeDriverRides([], [his("none", null), his("old", 100), his("new", 900), his("created", null, 500)]);
    expect(m.history.map((r) => r.id)).toEqual(["new", "created", "old", "none"]);
  });
  it("ne mute pas les listes reçues", () => {
    const a = [act("x", "assigned", 2), act("y", "assigned", 1)];
    const h = [his("p", 1), his("q", 2)];
    mergeDriverRides(a, h);
    expect(a.map((r) => r.id)).toEqual(["x", "y"]);
    expect(h.map((r) => r.id)).toEqual(["p", "q"]);
  });
  it("résultat stable pour des dates égales", () => {
    const m = mergeDriverRides([act("a", "assigned", 5), act("b", "assigned", 5), act("c", "assigned", 5)], []);
    expect(m.active.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
});

describe("garde de configuration : variantes", () => {
  const stg = "https://izymoto-staging.vercel.app";
  const prod = (apiBaseUrl: string) => nonProductionConfigProblems({ profile: "preview", firebaseProjectId: "izymoto-staging-1dec9", apiBaseUrl });
  const proj = (firebaseProjectId: string) => nonProductionConfigProblems({ profile: "development", firebaseProjectId, apiBaseUrl: stg });
  it("casse, espaces, barres obliques finales : refusés", () => {
    for (const u of ["https://izymoto.com", "  https://IZYMOTO.com/  ", "https://izymoto.com///", "https://www.izymoto.com/", "HTTPS://WWW.IZYMOTO.COM", "\thttps://izymoto.com\n"]) {
      expect(prod(u), u).toHaveLength(1);
    }
    for (const id of ["izymoto", "IZYMOTO", " izymoto ", "izymoto\n"]) expect(proj(id), id).toHaveLength(1);
  });
  it("staging, projets voisins et domaines proches : acceptés (pas de faux positif)", () => {
    for (const u of [stg, "https://izymoto-staging.vercel.app/", "https://izymoto.com.evil.app", "https://notizymoto.com"]) expect(prod(u), u).toEqual([]);
    for (const id of ["izymoto-staging-1dec9", "izymoto-prod", "demo-izymoto", ""]) expect(proj(id), id).toEqual([]);
  });
  it("valeurs absentes (undefined / null) : pas d'exception", () => {
    expect(() => nonProductionConfigProblems({ profile: "preview", firebaseProjectId: undefined, apiBaseUrl: undefined })).not.toThrow();
    expect(() => nonProductionConfigProblems({ profile: "preview", firebaseProjectId: null, apiBaseUrl: null } as never)).not.toThrow();
  });
  it("corrigé : variantes de la production non détectées (http://, port :443, point final, chemin, requête)", () => {
    for (const u of ["http://izymoto.com", "https://izymoto.com:443", "https://izymoto.com.", "https://izymoto.com/api", "https://izymoto.com?x=1", "izymoto.com"]) {
      expect(prod(u), u).toHaveLength(1);
    }
  });
});
