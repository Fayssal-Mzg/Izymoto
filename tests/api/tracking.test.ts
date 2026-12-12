// Lot M3b : fonctions pures du suivi de course (lib/rides/tracking.ts). Aucun émulateur requis.
import { describe, expect, it } from "vitest";
import {
  bearing,
  computeEta,
  decodePolyline,
  displayHeading,
  distanceToPolyline,
  haversine,
  interpolationDurationMs,
  isOffRoute,
  isStale,
  lerpAngle,
  remainingAlong,
  shouldJump,
  smoothSpeed,
} from "@/lib/rides/tracking";

// Exemple officiel de la documentation Google (algorithme de polyligne encodée).
const GOOGLE_SAMPLE = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

describe("decodePolyline", () => {
  it("décode l'exemple de référence", () => {
    expect(decodePolyline(GOOGLE_SAMPLE)).toEqual([
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ]);
  });
  it("chaîne vide, tronquée ou invalide -> tableau vide (jamais d'exception)", () => {
    expect(decodePolyline("")).toEqual([]);
    expect(decodePolyline("_p~iF~ps|U_")).toEqual([]);
    expect(decodePolyline("é€ ")).toEqual([]);
    expect(decodePolyline(undefined as unknown as string)).toEqual([]);
    expect(decodePolyline("a".repeat(200_001))).toEqual([]);
  });
});

describe("haversine / bearing", () => {
  it("Paris -> Orly ~ 13 km ; distance nulle ; symétrique", () => {
    const paris = { lat: 48.8566, lng: 2.3522 };
    const orly = { lat: 48.7262, lng: 2.3652 };
    const d = haversine(paris, orly);
    expect(d).toBeGreaterThan(14_000);
    expect(d).toBeLessThan(15_000);
    expect(haversine(paris, paris)).toBe(0);
    expect(haversine(paris, orly)).toBeCloseTo(haversine(orly, paris), 6);
  });
  it("azimuts cardinaux", () => {
    const o = { lat: 48, lng: 2 };
    expect(bearing(o, { lat: 49, lng: 2 })).toBeCloseTo(0, 3);
    expect(bearing(o, { lat: 48, lng: 3 })).toBeCloseTo(90, 0);
    expect(bearing(o, { lat: 47, lng: 2 })).toBeCloseTo(180, 3);
    expect(bearing(o, { lat: 48, lng: 1 })).toBeCloseTo(270, 0);
  });
});

describe("lerpAngle", () => {
  it("prend le plus court chemin à travers 0/360", () => {
    expect(lerpAngle(350, 10, 0.5)).toBeCloseTo(0, 6);
    expect(lerpAngle(10, 350, 0.5)).toBeCloseTo(0, 6);
    expect(lerpAngle(0, 90, 0.5)).toBeCloseTo(45, 6);
    expect(lerpAngle(90, 90, 0.7)).toBeCloseTo(90, 6);
  });
  it("t = 0 et t = 1 retrouvent les bornes ; résultat dans [0, 360)", () => {
    expect(lerpAngle(30, 200, 0)).toBeCloseTo(30, 6);
    expect(lerpAngle(30, 200, 1)).toBeCloseTo(200, 6);
    for (const [a, b, t] of [[359, 1, 0.9], [1, 359, 0.9], [720, -90, 0.5]]) {
      const r = lerpAngle(a, b, t);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThan(360);
    }
  });
});

// Ligne droite plein est, ~1,11 km par 0,01° de longitude à 0° (équateur : calculs simples).
const LINE = [
  { lat: 0, lng: 0 },
  { lat: 0, lng: 0.01 },
  { lat: 0, lng: 0.02 },
];
const KM = 1.11195; // longueur de 0,01° d équateur, en km

describe("distanceToPolyline / remainingAlong", () => {
  it("point sur la ligne : distance nulle, reste = longueur après le point", () => {
    const p = { lat: 0, lng: 0.005 };
    expect(distanceToPolyline(p, LINE)).toBeLessThan(1);
    expect(remainingAlong(p, LINE)).toBeGreaterThan(KM * 1.5 * 1000 - 100);
    expect(remainingAlong(p, LINE)).toBeLessThan(KM * 1.5 * 1000 + 100);
  });
  it("point décalé de 0,001° au nord ~ 111 m", () => {
    const d = distanceToPolyline({ lat: 0.001, lng: 0.005 }, LINE);
    expect(d).toBeGreaterThan(105);
    expect(d).toBeLessThan(117);
  });
  it("avant le départ : distance = écart au premier point, reste = toute la ligne", () => {
    const p = { lat: 0, lng: -0.001 };
    expect(distanceToPolyline(p, LINE)).toBeGreaterThan(105);
    expect(remainingAlong(p, LINE)).toBeGreaterThan(2 * KM * 1000 - 50);
  });
  it("après l'arrivée : reste nul", () => {
    expect(remainingAlong({ lat: 0, lng: 0.03 }, LINE)).toBeLessThan(1);
  });
  it("polyligne vide : distance infinie, reste 0 ; un seul point toléré", () => {
    expect(distanceToPolyline({ lat: 0, lng: 0 }, [])).toBe(Infinity);
    expect(remainingAlong({ lat: 0, lng: 0 }, [])).toBe(0);
    expect(distanceToPolyline({ lat: 0, lng: 0.001 }, [{ lat: 0, lng: 0 }])).toBeGreaterThan(100);
  });
  it("segments dupliqués (longueur nulle) sans NaN", () => {
    const d = distanceToPolyline({ lat: 0, lng: 0.001 }, [{ lat: 0, lng: 0 }, { lat: 0, lng: 0 }]);
    expect(Number.isFinite(d)).toBe(true);
  });
});

describe("interpolation et état de la position", () => {
  it("durée d'animation bornée entre 1 s et 6 s", () => {
    expect(interpolationDurationMs(0, 400)).toBe(1000);
    expect(interpolationDurationMs(0, 4000)).toBe(4000);
    expect(interpolationDurationMs(0, 20_000)).toBe(6000);
    expect(interpolationDurationMs(5000, 1000)).toBe(1000); // horloges incohérentes
  });
  it("saut direct si écart > 15 s ou > 500 m", () => {
    const a = { lat: 48.85, lng: 2.35 };
    expect(shouldJump(a, { lat: 48.8501, lng: 2.35 }, 0, 4000)).toBe(false);
    expect(shouldJump(a, { lat: 48.8501, lng: 2.35 }, 0, 16_000)).toBe(true);
    expect(shouldJump(a, { lat: 48.86, lng: 2.35 }, 0, 4000)).toBe(true);
  });
  it("position grisée au-delà de 30 s", () => {
    expect(isStale(29_000)).toBe(false);
    expect(isStale(30_000)).toBe(false);
    expect(isStale(30_001)).toBe(true);
    expect(isStale(Number.NaN)).toBe(true);
  });
});

describe("displayHeading", () => {
  const prev = { lat: 48.85, lng: 2.35 };
  it("utilise le cap du GPS si le chauffeur roule (> 1 m/s)", () => {
    expect(displayHeading(prev, { lat: 48.851, lng: 2.35, heading: 123, speed: 8 }, 10)).toBe(123);
  });
  it("à l'arrêt : azimut entre relevés distants de plus de 5 m", () => {
    const h = displayHeading(prev, { lat: 48.851, lng: 2.35, heading: 123, speed: 0.2 }, 10);
    expect(h).toBeCloseTo(0, 1);
  });
  it("à l'arrêt et immobile : dernier cap", () => {
    expect(displayHeading(prev, { lat: 48.850001, lng: 2.35, heading: null, speed: 0 }, 77)).toBe(77);
    expect(displayHeading(null, { lat: 48.85, lng: 2.35, heading: null, speed: null }, null)).toBeNull();
  });
});

describe("smoothSpeed et déviation", () => {
  it("moyenne exponentielle α = 0,2, vitesses <= 1 m/s ignorées", () => {
    let s = { value: null as number | null, samples: 0 };
    s = smoothSpeed(s, 10);
    expect(s).toEqual({ value: 10, samples: 1 });
    s = smoothSpeed(s, 20);
    expect(s.value).toBeCloseTo(12, 6);
    expect(smoothSpeed(s, 0.5)).toBe(s);
    expect(smoothSpeed(s, null)).toBe(s);
    expect(smoothSpeed(s, Number.NaN)).toBe(s);
  });
  it("déviation : deux relevés précis consécutifs au-delà de 150 m", () => {
    expect(isOffRoute([{ distance: 400, accuracy: 10 }])).toBe(false);
    expect(isOffRoute([{ distance: 400, accuracy: 10 }, { distance: 300, accuracy: 20 }])).toBe(true);
    expect(isOffRoute([{ distance: 400, accuracy: 10 }, { distance: 100, accuracy: 20 }])).toBe(false);
    expect(isOffRoute([{ distance: 400, accuracy: 10 }, { distance: 300, accuracy: 80 }])).toBe(false);
    expect(isOffRoute([{ distance: 400, accuracy: null }, { distance: 300, accuracy: 10 }])).toBe(false);
    expect(isOffRoute([{ distance: 10, accuracy: 10 }, { distance: 400, accuracy: 10 }, { distance: 300, accuracy: 10 }])).toBe(true);
  });
});

describe("computeEta", () => {
  const now = Date.UTC(2026, 11, 12, 10, 0, 0);
  // Itinéraire de 2,22 km (équateur) annoncé en 300 s (7,4 m/s).
  const route = { points: LINE, distanceMeters: 2224, durationSeconds: 300 };
  const none = { value: null, samples: 0 };

  it("avec itinéraire : reste le long de la polyligne / vitesse de l'itinéraire, arrondi à la minute", () => {
    const eta = computeEta({ position: { lat: 0, lng: 0 }, route, smoothedSpeed: none, nowMs: now })!;
    expect(eta.approximate).toBe(false);
    expect(eta.arrivalMs % 60_000).toBe(0);
    expect(eta.arrivalMs - now).toBe(5 * 60_000);
  });
  it("à mi-chemin : environ la moitié du temps", () => {
    const eta = computeEta({ position: { lat: 0, lng: 0.01 }, route, smoothedSpeed: none, nowMs: now })!;
    const minutes = (eta.arrivalMs - now) / 60_000; // 2,5 min arrondi à la minute
    expect(minutes === 2 || minutes === 3).toBe(true);
  });
  it("mélange 50/50 avec la vitesse observée dès 5 relevés, ignorée avant", () => {
    const base = { position: { lat: 0, lng: 0 }, route, nowMs: now };
    const avant = computeEta({ ...base, smoothedSpeed: { value: 3.7, samples: 4 } })!;
    expect(avant.arrivalMs - now).toBe(5 * 60_000);
    const apres = computeEta({ ...base, smoothedSpeed: { value: 3.7, samples: 5 } })!; // (7,41 + 3,7) / 2 = 5,56 m/s
    expect((apres.arrivalMs - now) / 60_000).toBe(7);
  });
  it("sans itinéraire : estimation à vol d'oiseau, signalée approximative", () => {
    const eta = computeEta({
      position: { lat: 0, lng: 0 },
      destination: { lat: 0, lng: 0.01 },
      smoothedSpeed: none,
      nowMs: now,
    })!;
    expect(eta.approximate).toBe(true);
    expect(eta.remainingMeters).toBeGreaterThan(1400); // ~1112 m x 1,3
    expect(eta.arrivalMs % 60_000).toBe(0);
  });
  it("sans itinéraire ni destination : null ; itinéraire dégénéré : repli", () => {
    expect(computeEta({ position: { lat: 0, lng: 0 }, smoothedSpeed: none, nowMs: now })).toBeNull();
    const eta = computeEta({
      position: { lat: 0, lng: 0 },
      route: { points: [], distanceMeters: 0, durationSeconds: 0 },
      destination: { lat: 0, lng: 0.01 },
      smoothedSpeed: none,
      nowMs: now,
    });
    expect(eta?.approximate).toBe(true);
  });
  it("vitesse nulle ou absurde : plancher, jamais d'infini", () => {
    const eta = computeEta({ position: { lat: 0, lng: 0 }, route, smoothedSpeed: { value: 0.01, samples: 9 }, nowMs: now })!;
    expect(Number.isFinite(eta.arrivalMs)).toBe(true);
  });
});
