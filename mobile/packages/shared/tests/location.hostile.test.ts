import { describe, expect, it } from "vitest";
import { shouldSend, toLocationDoc, trackingWindowOpen, type LocationDoc, type RawFix, type SentState } from "../src/location";

const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
const H = 3_600_000;
const fix = (over: Partial<RawFix> = {}): RawFix => ({
  latitude: 48.85661, longitude: 2.35222, heading: 90, speed: 5, accuracy: 10, timestamp: NOW - 500, ...over,
});

// Miroir des bornes de la règle rideLocations (firestore.rules).
function passesRules(d: LocationDoc, uid: string): boolean {
  const keysOk = Object.keys(d).every((k) => ["driverId", "lat", "lng", "heading", "speed", "accuracy"].includes(k));
  const opt = (v: unknown, lo: number, hi: number) => v === null || (typeof v === "number" && v >= lo && v <= hi);
  return (
    keysOk && d.driverId === uid &&
    typeof d.lat === "number" && d.lat >= -90 && d.lat <= 90 &&
    typeof d.lng === "number" && d.lng >= -180 && d.lng <= 180 &&
    opt(d.heading, 0, 359.99) && opt(d.speed, 0, 70) && opt(d.accuracy, 0, 5000)
  );
}

describe("toLocationDoc hostile", () => {
  it.each([NaN, Infinity, -Infinity, "48" as unknown as number, null as unknown as number, undefined as unknown as number])(
    "latitude/longitude invalides %s : rejeté", (v) => {
      expect(toLocationDoc(fix({ latitude: v }), "u", NOW)).toBeNull();
      expect(toLocationDoc(fix({ longitude: v }), "u", NOW)).toBeNull();
    });
  it("timestamp non fini : rejeté", () => {
    expect(toLocationDoc(fix({ timestamp: NaN }), "u", NOW)).toBeNull();
    expect(toLocationDoc(fix({ timestamp: Infinity }), "u", NOW)).toBeNull();
  });
  it.each([[90.00001, 0], [-90.00001, 0], [0, 180.00001], [0, -180.00001], [91, 0], [0, 181]])("hors bornes %s,%s : rejeté", (la, lo) => {
    expect(toLocationDoc(fix({ latitude: la, longitude: lo }), "u", NOW)).toBeNull();
  });
  it("bornes exactes acceptées et conformes", () => {
    for (const [la, lo] of [[90, 180], [-90, -180], [0, 0]]) {
      const d = toLocationDoc(fix({ latitude: la, longitude: lo }), "u", NOW);
      expect(d && passesRules(d, "u")).toBe(true);
    }
  });
  it.each([-1, 360, 720, -0.5, NaN, Infinity, 1e9])("cap %s : null", (h) => {
    expect(toLocationDoc(fix({ heading: h }), "u", NOW)?.heading).toBeNull();
  });
  it.each([0, 359.99, 359.95, 359.949, 359.9999, 0.04])("cap limite %s : conforme aux règles (< 360)", (h) => {
    const d = toLocationDoc(fix({ heading: h }), "u", NOW)!;
    expect(passesRules(d, "u")).toBe(true);
  });
  it.each([-1, -0.01, 70.01, 1000, NaN, Infinity])("vitesse %s : null", (s) => {
    expect(toLocationDoc(fix({ speed: s }), "u", NOW)?.speed).toBeNull();
  });
  it("vitesse 0 et 70 conservées", () => {
    expect(toLocationDoc(fix({ speed: 0 }), "u", NOW)?.speed).toBe(0);
    expect(toLocationDoc(fix({ speed: 70 }), "u", NOW)?.speed).toBe(70);
  });
  it("précision 0 acceptée, 200 acceptée, 201 / -1 / NaN rejetés", () => {
    expect(toLocationDoc(fix({ accuracy: 0 }), "u", NOW)?.accuracy).toBe(0);
    expect(toLocationDoc(fix({ accuracy: 200 }), "u", NOW)?.accuracy).toBe(200);
    for (const a of [201, 200.01, -1, NaN, Infinity]) expect(toLocationDoc(fix({ accuracy: a }), "u", NOW)).toBeNull();
  });
  it("relevé daté du futur : 10 s accepté, 11 s rejeté ; passé idem", () => {
    expect(toLocationDoc(fix({ timestamp: NOW + 10_000 }), "u", NOW)).not.toBeNull();
    expect(toLocationDoc(fix({ timestamp: NOW + 11_000 }), "u", NOW)).toBeNull();
    expect(toLocationDoc(fix({ timestamp: NOW - 10_000 }), "u", NOW)).not.toBeNull();
    expect(toLocationDoc(fix({ timestamp: NOW - 11_000 }), "u", NOW)).toBeNull();
  });
  it("uid vide / non chaîne : rejeté", () => {
    expect(toLocationDoc(fix(), "", NOW)).toBeNull();
    expect(toLocationDoc(fix(), undefined as unknown as string, NOW)).toBeNull();
  });
  it("relevé null / champs en trop : jamais de champ hors liste", () => {
    expect(toLocationDoc(null as unknown as RawFix, "u", NOW)).toBeNull();
    const d = toLocationDoc({ ...fix(), altitude: 3, ts: 1, driverId: "evil" } as RawFix, "u", NOW)!;
    expect(d.driverId).toBe("u");
    expect(passesRules(d, "u")).toBe(true);
  });
  it("fuzz : tout document produit passe les bornes des règles", () => {
    const vals = [NaN, Infinity, -Infinity, -1, 0, 0.5, 89.99999, 90, 91, 179.999999, 180, 181, 359.99, 359.999, 360, 720, 69.999, 70, 71, 199.99, 200, 201, 5000, 1e12, -0, null, undefined];
    let produced = 0;
    for (const a of vals) for (const b of vals) for (const c of vals) {
      const d = toLocationDoc({ latitude: a as number, longitude: b as number, heading: c as number, speed: a as number, accuracy: b as number, timestamp: NOW }, "u", NOW);
      if (d) { produced++; expect(passesRules(d, "u")).toBe(true); }
    }
    expect(produced).toBeGreaterThan(0);
  });
});

const st = (over: Partial<SentState> = {}): SentState => ({ lat: 48.85661, lng: 2.35222, heading: 90, at: NOW, ...over });
const dd = (over: Partial<LocationDoc> = {}): LocationDoc => ({ driverId: "u", lat: 48.85661, lng: 2.35222, heading: 90, speed: 0, accuracy: 5, ...over });
const north = (m: number) => 48.85661 + m / 111_195;

describe("shouldSend hostile", () => {
  it("rafale : 100 relevés en 3,9 s, un seul départ possible", () => {
    let last: SentState | null = null; let sent = 0;
    for (let i = 0; i < 100; i++) {
      const now = NOW + i * 39; const d = dd({ lat: north(i * 5) });
      if (shouldSend(last, d, now)) { sent++; last = { lat: d.lat, lng: d.lng, heading: d.heading, at: now }; }
    }
    expect(sent).toBe(1);
  });
  it("au pas de 4 s en mouvement : jamais plus d'une écriture par 4 s (règle : 2 s)", () => {
    let last: SentState | null = null; const times: number[] = [];
    for (let t = 0; t < 120_000; t += 250) {
      const d = dd({ lat: north(t / 10) });
      if (shouldSend(last, d, NOW + t)) { times.push(t); last = { lat: d.lat, lng: d.lng, heading: d.heading, at: NOW + t }; }
    }
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(4_000);
  });
  it("arrêt total 2 min : au plus 1 écriture / 30 s", () => {
    let last: SentState | null = st(); let n = 0;
    for (let t = 1000; t <= 120_000; t += 1000) if (shouldSend(last, dd(), NOW + t)) { n++; last = st({ at: NOW + t }); }
    expect(n).toBe(4);
  });
  it("horloge qui recule : autorisé (jamais bloquant)", () => {
    expect(shouldSend(st({ at: NOW + H }), dd(), NOW)).toBe(true);
  });
  it("seuils exacts : 4 s pile et 10 m", () => {
    expect(shouldSend(st(), dd({ lat: north(50) }), NOW + 3_999)).toBe(false);
    expect(shouldSend(st(), dd({ lat: north(50) }), NOW + 4_000)).toBe(true);
    expect(shouldSend(st(), dd({ lat: north(5) }), NOW + 5_000)).toBe(false);
    expect(shouldSend(st(), dd({ lat: north(11) }), NOW + 5_000)).toBe(true);
    expect(shouldSend(st(), dd(), NOW + 29_999)).toBe(false);
    expect(shouldSend(st(), dd(), NOW + 30_000)).toBe(true);
  });
  it("demi-tour (cap +180°) sur place : envoyé après 4 s", () => {
    expect(shouldSend(st({ heading: 0 }), dd({ heading: 180 }), NOW + 4_000)).toBe(true);
    expect(shouldSend(st({ heading: 350 }), dd({ heading: 5 }), NOW + 4_000)).toBe(false); // 15°
    expect(shouldSend(st({ heading: 350 }), dd({ heading: 15 }), NOW + 4_000)).toBe(true); // 25°
  });
  it("cap inconnu des deux côtés : pas d'envoi sur le seul cap", () => {
    expect(shouldSend(st({ heading: null }), dd({ heading: 180 }), NOW + 5_000)).toBe(false);
  });
  it("coordonnées NaN dans l'état précédent : pas de plantage", () => {
    expect(() => shouldSend(st({ lat: NaN }), dd(), NOW + 5_000)).not.toThrow();
  });
});

const ts = (ms: number) => ({ toDate: () => new Date(ms), seconds: Math.floor(ms / 1000) });
const bk = (over: Record<string, unknown> = {}) => ({ status: "assigned", trackingOpensAt: undefined as unknown, reservationDate: undefined as unknown, ...over });

describe("trackingWindowOpen hostile (comparé à leadOk de firestore.rules)", () => {
  const T = Date.UTC(2026, 11, 12, 14, 0, 0);
  it("trackingOpensAt Timestamp : ouvre pile à l'instant", () => {
    expect(trackingWindowOpen(bk({ trackingOpensAt: ts(T) }), T - 1)).toBe(false);
    expect(trackingWindowOpen(bk({ trackingOpensAt: ts(T) }), T)).toBe(true);
  });
  it("trackingOpensAt objet {seconds} (Timestamp sérialisé) : lu", () => {
    expect(trackingWindowOpen(bk({ trackingOpensAt: { seconds: T / 1000 } }), T - 1)).toBe(false);
    expect(trackingWindowOpen(bk({ trackingOpensAt: { seconds: T / 1000 } }), T)).toBe(true);
  });
  it("trackingOpensAt prime sur reservationDate, même s'il est plus tardif", () => {
    expect(trackingWindowOpen(bk({ trackingOpensAt: ts(T + H), reservationDate: ts(T) }), T)).toBe(false);
  });
  it("in_progress : ouvert quelles que soient les dates", () => {
    expect(trackingWindowOpen(bk({ status: "in_progress", trackingOpensAt: ts(T + 99 * H) }), T)).toBe(true);
  });
  it("ISO sans fuseau = heure de Paris (hiver UTC+1, été UTC+2)", () => {
    // 12/12 15:00 Paris = 14:00 UTC ; ouverture 13:00 UTC
    const o = Date.UTC(2026, 11, 12, 13, 0, 0);
    expect(trackingWindowOpen(bk({ reservationDate: "2026-12-12T15:00" }), o - 1)).toBe(false);
    expect(trackingWindowOpen(bk({ reservationDate: "2026-12-12T15:00" }), o)).toBe(true);
    const s = Date.UTC(2026, 6, 1, 13, 0, 0); // 01/07 16:00 Paris = 14:00 UTC, ouverture 13:00 UTC
    expect(trackingWindowOpen(bk({ reservationDate: "2026-07-01T16:00:00" }), s - 1)).toBe(false);
    expect(trackingWindowOpen(bk({ reservationDate: "2026-07-01T16:00:00" }), s)).toBe(true);
  });
  it("ISO avec fuseau : instant absolu (Z, +02:00)", () => {
    const o = Date.UTC(2026, 11, 12, 13, 0, 0);
    expect(trackingWindowOpen(bk({ reservationDate: "2026-12-12T14:00:00Z" }), o - 1)).toBe(false);
    expect(trackingWindowOpen(bk({ reservationDate: "2026-12-12T16:00:00+02:00" }), o)).toBe(true);
  });
  it("changement d'heure : 2026-03-29 (02:30 inexistant) et 2026-10-25 (02:30 ambigu) sans plantage, ouverture à ±1 h de la valeur naïve", () => {
    for (const s of ["2026-03-29T02:30:00", "2026-10-25T02:30:00", "2026-03-29T03:30:00", "2026-10-25T03:30:00"]) {
      const naive = Date.parse(s + "Z");
      const lo = naive - 2 * H - 60 * 60_000, hi = naive - 1 * H - 60 * 60_000; // départ Paris = naïf - 1 h ou - 2 h
      expect(trackingWindowOpen(bk({ reservationDate: s }), lo - 1)).toBe(false);
      expect(trackingWindowOpen(bk({ reservationDate: s }), hi + 1)).toBe(true);
    }
  });
  it("Paris 2026-10-25T03:30 (hiver, UTC+1) : ouverture exacte 01:30 UTC − ... = 02:30 − 60 min", () => {
    const dep = Date.UTC(2026, 9, 25, 2, 30, 0); // 03:30 CET
    expect(trackingWindowOpen(bk({ reservationDate: "2026-10-25T03:30:00" }), dep - H - 1)).toBe(false);
    expect(trackingWindowOpen(bk({ reservationDate: "2026-10-25T03:30:00" }), dep - H)).toBe(true);
  });
  it.each(["", "demain", "2026-13-40T10:00", "2026-02-30T10:00:00", "2026-12-12T25:00", "12/12/2026 15:00", "2026-12-12", {}, [], NaN, 0, false])(
    "date illisible %j : ouvert (comme la règle pour un non-Timestamp)", (v) => {
      expect(trackingWindowOpen(bk({ reservationDate: v }), T)).toBe(true);
    });
  it("trackingOpensAt chaîne : ignoré, repli sur reservationDate (comme la règle)", () => {
    expect(trackingWindowOpen(bk({ trackingOpensAt: "2099-01-01T00:00:00Z", reservationDate: ts(T + 2 * H) }), T)).toBe(false);
    expect(trackingWindowOpen(bk({ trackingOpensAt: "2099-01-01T00:00:00Z", reservationDate: ts(T + 30 * 60_000) }), T)).toBe(true);
  });
  it("trackingOpensAt illisible + reservationDate Timestamp : repli -60 min", () => {
    expect(trackingWindowOpen(bk({ trackingOpensAt: {}, reservationDate: ts(T + 2 * H) }), T)).toBe(false);
  });
  it("ÉCART app/règle : sans trackingOpensAt, reservationDate en chaîne ISO future (course héritée) : règle = ouvert, app = fermé (app plus stricte, sans danger)", () => {
    // Règle : !(trackingOpensAt is timestamp) && !(reservationDate is timestamp) => ouvert.
    expect(trackingWindowOpen(bk({ reservationDate: "2026-12-13T15:00" }), T)).toBe(false);
  });
});
