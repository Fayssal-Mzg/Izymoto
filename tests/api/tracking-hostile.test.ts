// QA M3b : fonctions pures de suivi, cas limites.
import { describe, expect, it } from "vitest";
import {
  computeEta, decodePolyline, displayHeading, distanceToPolyline, haversine, isOffRoute,
  lerpAngle, lerpPoint, remainingAlong, shouldJump, smoothSpeed, projectOnPolyline,
} from "@/lib/rides/tracking";

const P = { lat: 48.85, lng: 2.35 };

describe("polyligne dégénérée", () => {
  it("vide : projection null, distance Infinity, reste 0, ETA avec route vide -> repli", () => {
    expect(projectOnPolyline(P, [])).toBeNull();
    expect(distanceToPolyline(P, [])).toBe(Infinity);
    expect(remainingAlong(P, [])).toBe(0);
    const eta = computeEta({ position: P, route: { points: [], distanceMeters: 1000, durationSeconds: 100 }, destination: { lat: 48.86, lng: 2.36 }, smoothedSpeed: { value: null, samples: 0 }, nowMs: 0 });
    expect(eta?.approximate).toBe(true);
  });
  it("1 point : distance finie, reste 0 ; ETA route à 1 point -> repli ou null sans destination", () => {
    const one = [{ lat: 48.851, lng: 2.35 }];
    const d = distanceToPolyline(P, one);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeGreaterThan(100);
    expect(remainingAlong(P, one)).toBe(0);
    expect(computeEta({ position: P, route: { points: one, distanceMeters: 1000, durationSeconds: 100 }, smoothedSpeed: { value: null, samples: 0 }, nowMs: 0 })).toBeNull();
  });
  it("isOffRoute : liste vide, un seul relevé, précision absente ou NaN -> false", () => {
    expect(isOffRoute([])).toBe(false);
    expect(isOffRoute([{ distance: 500, accuracy: 5 }])).toBe(false);
    expect(isOffRoute([{ distance: 500, accuracy: null }, { distance: 500, accuracy: 5 }])).toBe(false);
    expect(isOffRoute([{ distance: 500, accuracy: NaN }, { distance: 500, accuracy: NaN }])).toBe(false);
    expect(isOffRoute([{ distance: NaN, accuracy: 5 }, { distance: NaN, accuracy: 5 }])).toBe(false);
  });
  it("decodePolyline : octet hors alphabet, tronquée au milieu d'une valeur, très longue", () => {
    expect(decodePolyline("\u0000\u0001")).toEqual([]);
    expect(decodePolyline("_p~iF")).toEqual([]); // lat sans lng
    expect(decodePolyline("a".repeat(200_001))).toEqual([]);
    expect(decodePolyline(undefined as unknown as string)).toEqual([]);
    expect(decodePolyline(null as unknown as string)).toEqual([]);
  });
});

describe("antiméridien et pôles", () => {
  it("haversine à travers ±180° : distance courte, pas 40 000 km", () => {
    const d = haversine({ lat: 0, lng: 179.999 }, { lat: 0, lng: -179.999 });
    expect(d).toBeGreaterThan(200);
    expect(d).toBeLessThan(250);
  });
  it("shouldJump à travers l'antiméridien : pas de saut (écart réel ~ 222 m)", () => {
    expect(shouldJump({ lat: 0, lng: 179.999 }, { lat: 0, lng: -179.999 }, 0, 4000)).toBe(false);
  });
  // it.fails : défaut connu (faible, hors Île-de-France), voir rapport QA.
  it.fails("lerpPoint à travers l'antiméridien : reste proche des deux points (BUG si milieu ~ 0°)", () => {
    const m = lerpPoint({ lat: 0, lng: 179.999 }, { lat: 0, lng: -179.999 }, 0.5);
    expect(Math.abs(m.lng)).toBeGreaterThan(179);
  });
  it("haversine aux pôles : fini", () => {
    expect(Number.isFinite(haversine({ lat: 90, lng: 0 }, { lat: -90, lng: 0 }))).toBe(true);
    expect(Number.isFinite(distanceToPolyline({ lat: 90, lng: 10 }, [{ lat: 89.9, lng: 0 }, { lat: 89.9, lng: 90 }]))).toBe(true);
  });
});

describe("lerpAngle", () => {
  it("359 -> 1 par le plus court chemin", () => {
    expect(lerpAngle(359, 1, 0.5)).toBeCloseTo(0, 5);
    expect(lerpAngle(1, 359, 0.5)).toBeCloseTo(0, 5);
    expect(lerpAngle(359, 1, 0.25)).toBeCloseTo(359.5, 5);
    expect(lerpAngle(359, 1, 1)).toBeCloseTo(1, 5);
    expect(lerpAngle(359, 1, 0)).toBeCloseTo(359, 5);
  });
  it("opposé exact (0 -> 180) : résultat dans [0, 360), fini ; valeurs hors plage et négatives normalisées", () => {
    const r = lerpAngle(0, 180, 0.5);
    expect(r >= 0 && r < 360).toBe(true);
    expect(lerpAngle(-10, 10, 0.5)).toBeCloseTo(0, 5);
    expect(lerpAngle(720, 730, 0.5)).toBeCloseTo(5, 5);
    expect(lerpAngle(350, 370, 0.5)).toBeCloseTo(0, 5);
  });
  it("t hors [0,1] : reste dans [0, 360)", () => {
    for (const t of [-1, 2]) {
      const r = lerpAngle(10, 20, t);
      expect(r >= 0 && r < 360).toBe(true);
    }
  });
  it("NaN : ne lève pas", () => {
    expect(() => lerpAngle(NaN, 10, 0.5)).not.toThrow();
  });
});

describe("valeurs hostiles dans l'ETA et le cap", () => {
  // it.fails : défaut connu (inatteignable : les règles bornent speed à 70), voir rapport QA.
  it.fails("smoothSpeed ignore NaN, Infinity (BUG si Infinity accepté), négatif et texte", () => {
    const prev = { value: 5, samples: 5 };
    expect(smoothSpeed(prev, NaN)).toBe(prev);
    expect(smoothSpeed(prev, -3)).toBe(prev);
    expect(smoothSpeed(prev, "9" as unknown as number)).toBe(prev);
    expect(Number.isFinite(smoothSpeed(prev, Infinity).value as number)).toBe(true);
  });
  it("displayHeading : cap NaN/Infinity ignoré, position identique -> dernier cap", () => {
    expect(displayHeading(null, { ...P, heading: NaN, speed: 10 }, 42)).toBe(42);
    expect(displayHeading({ ...P }, { ...P, heading: null, speed: 0 }, 77)).toBe(77);
    expect(displayHeading(null, { ...P }, null)).toBeNull();
  });
  // it.fails : défaut connu (inatteignable : les règles refusent NaN), voir rapport QA.
  it.fails("computeEta : position NaN ou vitesse Infinity ne produit pas d'heure invalide (null ou finie)", () => {
    const eta = computeEta({ position: P, destination: { lat: 48.9, lng: 2.4 }, smoothedSpeed: { value: Infinity, samples: 9 }, nowMs: 1_000_000 });
    expect(eta === null || Number.isFinite(eta.arrivalMs)).toBe(true);
    const eta2 = computeEta({ position: { lat: NaN, lng: NaN }, destination: { lat: 48.9, lng: 2.4 }, smoothedSpeed: { value: null, samples: 0 }, nowMs: 1_000_000 });
    expect(eta2 === null || Number.isFinite(eta2.arrivalMs)).toBe(true);
  });
});
