import { describe, expect, it } from "vitest";
import { formatDeviceAddress } from "../src/trip/deviceAddress";
import { formatCents, formatDistance, formatDuration } from "../src/trip/format";
import { decodePolyline } from "../src/trip/polyline";
import { priceChangeNotice, quoteExpired, refreshDelayMs } from "../src/trip/quoteState";
import { RECENTS_MAX, addRecent, parseRecents, serializeRecents } from "../src/trip/recents";
import { SESSION_TOKEN_PATTERN, makeSessionToken, searchableInput } from "../src/trip/sessionToken";
import { clampLater, dayOptions, defaultLater, laterBounds, parisWall, stepWall, validateLater, whenPayload, withDay, formatDay, formatTime } from "../src/trip/when";

describe("polyligne", () => {
  it("exemple de référence Google", () => {
    expect(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@")).toEqual([
      { latitude: 38.5, longitude: -120.2 },
      { latitude: 40.7, longitude: -120.95 },
      { latitude: 43.252, longitude: -126.453 },
    ]);
  });
  it("vide, tronquée ou invalide : aucune coordonnée", () => {
    expect(decodePolyline("")).toEqual([]);
    expect(decodePolyline("_p~iF")).toEqual([]);
    expect(decodePolyline("é€ ")).toEqual([]);
    expect(decodePolyline("x".repeat(300_000))).toEqual([]);
  });
});

describe("dernières adresses", () => {
  const p = (n: number) => ({ address: `${n} rue de Paris, 75001 Paris`, lat: 48.85, lng: 2.35 });
  it("la plus récente en tête, sans doublon (adresse insensible à la casse)", () => {
    const list = addRecent(addRecent([], p(1)), p(2));
    expect(list.map((x) => x.address[0])).toEqual(["2", "1"]);
    const again = addRecent(list, { ...p(1), address: "1 RUE DE PARIS, 75001 PARIS " });
    expect(again).toHaveLength(2);
    expect(again[0]!.address.startsWith("1 RUE")).toBe(true);
  });
  it("10 au plus", () => {
    let list: ReturnType<typeof addRecent> = [];
    for (let i = 0; i < 15; i++) list = addRecent(list, p(i));
    expect(list).toHaveLength(RECENTS_MAX);
    expect(list[0]!.address.startsWith("14")).toBe(true);
  });
  it("relecture tolérante : JSON invalide, entrées mal formées ou hors bornes ignorées", () => {
    expect(parseRecents("pas du json")).toEqual([]);
    expect(parseRecents(null)).toEqual([]);
    expect(parseRecents('{"a":1}')).toEqual([]);
    const raw = JSON.stringify([p(1), { address: "", lat: 1, lng: 1 }, { address: "x", lat: 999, lng: 1 }, { address: "y", lat: "1", lng: 1 }, null, p(2)]);
    expect(parseRecents(raw)).toHaveLength(2);
    expect(parseRecents(serializeRecents([p(1), p(2)]))).toEqual([p(1), p(2)]);
  });
});

describe("jeton de session et saisie", () => {
  it("24 caractères du jeu autorisé", () => {
    const token = makeSessionToken(Uint8Array.from({ length: 32 }, (_, i) => i * 37));
    expect(token).toMatch(SESSION_TOKEN_PATTERN);
    expect(token).toHaveLength(24);
    expect(() => makeSessionToken(new Uint8Array(4))).toThrow();
  });
  it("saisie de 2 à 200 caractères seulement", () => {
    expect(searchableInput("a")).toBeNull();
    expect(searchableInput("  12   rue ")).toBe("12 rue");
    expect(searchableInput("x".repeat(201))).toBeNull();
  });
});

describe("heure de départ « plus tard » (heure de Paris)", () => {
  it("heure murale de Paris : hiver UTC+1, été UTC+2", () => {
    expect(parisWall(new Date("2026-12-16T10:00:00Z")).toISOString()).toBe("2026-12-16T11:00:00.000Z");
    expect(parisWall(new Date("2026-07-16T10:00:00Z")).toISOString()).toBe("2026-07-16T12:00:00.000Z");
  });
  const now = new Date("2026-12-16T10:02:00Z"); // 11 h 02 à Paris
  it("bornes : 15 min minimum (arrondi aux 5 min), un an maximum", () => {
    const { min, max } = laterBounds(now);
    expect(min.toISOString()).toBe("2026-12-16T11:20:00.000Z");
    expect(max.toISOString().slice(0, 10)).toBe("2027-12-16");
  });
  it("valeur par défaut dans une heure ; hors bornes recadrée et signalée", () => {
    expect(defaultLater(now).toISOString().slice(0, 16)).toBe("2026-12-16T12:05");
    const tooSoon = new Date("2026-12-16T11:10:00Z");
    expect(validateLater(tooSoon, now)).toMatch(/15 minutes/);
    expect(clampLater(tooSoon, now).getTime()).toBe(laterBounds(now).min.getTime());
    expect(validateLater(new Date("2028-01-01T00:00:00Z"), now)).toMatch(/l'année/);
    expect(validateLater(new Date("2026-12-16T13:00:00Z"), now)).toBeNull();
  });
  it("pas de minutes et de jour restent dans les bornes", () => {
    const base = defaultLater(now);
    expect(stepWall(base, -600, now).getTime()).toBe(laterBounds(now).min.getTime());
    expect(stepWall(base, 5, now).getUTCMinutes()).toBe(10);
    const days = dayOptions(now, 3);
    expect(days.map((d) => d.toISOString().slice(0, 10))).toEqual(["2026-12-16", "2026-12-17", "2026-12-18"]);
    expect(withDay(base, days[2]!, now).toISOString().slice(0, 16)).toBe("2026-12-18T12:05");
  });
  it("corps `when` du devis : heure murale sans fuseau", () => {
    expect(whenPayload("now", null)).toEqual({ mode: "now" });
    expect(whenPayload("later", new Date("2026-12-20T14:30:00Z"))).toEqual({ mode: "later", at: "2026-12-20T14:30" });
    expect(whenPayload("later", null)).toEqual({ mode: "now" });
  });
  it("affichage en français", () => {
    const d = new Date("2026-12-20T14:05:00Z");
    expect(formatDay(d)).toBe("dimanche 20 déc.");
    expect(formatTime(d)).toBe("14 h 05");
  });
});

describe("devis : expiration et affichage", () => {
  const at = "2026-12-16T10:10:00.000Z";
  const t = Date.parse(at);
  it("expiré (avec marge de 5 s)", () => {
    expect(quoteExpired(at, t - 60_000)).toBe(false);
    expect(quoteExpired(at, t - 4_000)).toBe(true);
    expect(quoteExpired(null, t)).toBe(false);
    expect(quoteExpired("n'importe quoi", t)).toBe(false);
  });
  it("délai de renouvellement : avant l'expiration, jamais sous 1 s", () => {
    expect(refreshDelayMs(at, t - 60_000)).toBe(55_000);
    expect(refreshDelayMs(at, t + 1)).toBe(1_000);
    expect(refreshDelayMs(null, t)).toBeNull();
  });
  it("avis de changement de prix", () => {
    expect(priceChangeNotice(7600, 7600, formatCents)).toBeNull();
    expect(priceChangeNotice(null, 7600, formatCents)).toBeNull();
    expect(priceChangeNotice(7600, 9600, formatCents)).toBe("Le prix a été mis à jour : 96,00\u00a0€.");
  });
  it("formats", () => {
    expect(formatCents(7600)).toBe("76,00\u00a0€");
    expect(formatCents(12345)).toBe("123,45\u00a0€");
    expect(formatCents(105)).toBe("1,05\u00a0€");
    expect(formatDuration(1380)).toBe("23 min");
    expect(formatDuration(3900)).toBe("1 h 05");
    expect(formatDistance(17850)).toBe("17,9 km");
    expect(formatDistance(800)).toBe("800 m");
  });
});

describe("adresse de départ lue sur l'appareil", () => {
  it("exige rue, code postal à 5 chiffres et ville", () => {
    expect(formatDeviceAddress({ streetNumber: "10", street: "Rue de Rivoli", postalCode: "75001", city: "Paris" })).toBe("10 Rue de Rivoli, 75001 Paris");
    expect(formatDeviceAddress({ street: "Rue de Rivoli", postalCode: "75001", city: "Paris" })).toBe("Rue de Rivoli, 75001 Paris");
    expect(formatDeviceAddress({ street: "Rue de Rivoli", postalCode: null, city: "Paris" })).toBeNull();
    expect(formatDeviceAddress({ street: "Rue de Rivoli", postalCode: "7500", city: "Paris" })).toBeNull();
    expect(formatDeviceAddress({ postalCode: "75001", city: "Paris" })).toBeNull();
    expect(formatDeviceAddress(null)).toBeNull();
  });
});
