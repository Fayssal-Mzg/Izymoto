import { describe, expect, it } from "vitest";
import {
  HEARTBEAT_INTERVAL_MS,
  distanceMeters,
  hydrateTrackedBooking,
  isPermissionDenied,
  nextOpeningMs,
  pickTrackedRide,
  shouldSend,
  toLocationDoc,
  trackingWindowOpen,
  type LocationDoc,
  type RawFix,
  type SentState,
  type TrackedBooking,
} from "../src/location";

const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
const fix = (over: Partial<RawFix> = {}): RawFix => ({
  latitude: 48.856614,
  longitude: 2.352222,
  heading: 123.456,
  speed: 8.123,
  accuracy: 12.34,
  timestamp: NOW - 1_000,
  ...over,
});
// Timestamp Firestore simulé.
const ts = (ms: number) => ({ toDate: () => new Date(ms), seconds: Math.floor(ms / 1000) });

describe("toLocationDoc", () => {
  it("arrondit à 5 décimales et reprend le compte donné", () => {
    expect(toLocationDoc(fix(), "uid1", NOW)).toEqual({
      driverId: "uid1",
      lat: 48.85661,
      lng: 2.35222,
      heading: 123.5,
      speed: 8.12,
      accuracy: 12.3,
    });
  });

  it("cap et vitesse invalides (iOS : -1) deviennent null, le relevé reste valide", () => {
    const doc = toLocationDoc(fix({ heading: -1, speed: -1 }), "u", NOW);
    expect(doc?.heading).toBeNull();
    expect(doc?.speed).toBeNull();
    expect(toLocationDoc(fix({ heading: 360 }), "u", NOW)?.heading).toBeNull();
    expect(toLocationDoc(fix({ heading: NaN, speed: Infinity }), "u", NOW)).toMatchObject({ heading: null, speed: null });
    expect(toLocationDoc(fix({ heading: null, speed: null }), "u", NOW)).toMatchObject({ heading: null, speed: null });
    // vitesse hors bornes des règles (> 70 m/s) : null plutôt qu'un refus de toute l'écriture
    expect(toLocationDoc(fix({ speed: 71 }), "u", NOW)?.speed).toBeNull();
    expect(toLocationDoc(fix({ speed: 70 }), "u", NOW)?.speed).toBe(70);
  });

  it("cap arrondi jamais à 360 (bornes des règles : < 360)", () => {
    expect(toLocationDoc(fix({ heading: 359.97 }), "u", NOW)?.heading).toBe(0);
    expect(toLocationDoc(fix({ heading: 359.94 }), "u", NOW)?.heading).toBe(359.9);
  });

  it("rejette un relevé de plus de 10 s, ou daté du futur", () => {
    expect(toLocationDoc(fix({ timestamp: NOW - 10_000 }), "u", NOW)).not.toBeNull();
    expect(toLocationDoc(fix({ timestamp: NOW - 10_001 }), "u", NOW)).toBeNull();
    expect(toLocationDoc(fix({ timestamp: NOW + 10_001 }), "u", NOW)).toBeNull();
    expect(toLocationDoc(fix({ timestamp: NaN }), "u", NOW)).toBeNull();
  });

  it("rejette une précision > 200 m ou négative (iOS : relevé invalide), accepte l'inconnue", () => {
    expect(toLocationDoc(fix({ accuracy: 200 }), "u", NOW)).not.toBeNull();
    expect(toLocationDoc(fix({ accuracy: 200.5 }), "u", NOW)).toBeNull();
    expect(toLocationDoc(fix({ accuracy: -1 }), "u", NOW)).toBeNull();
    expect(toLocationDoc(fix({ accuracy: NaN }), "u", NOW)).toBeNull();
    expect(toLocationDoc(fix({ accuracy: null }), "u", NOW)?.accuracy).toBeNull();
    expect(toLocationDoc(fix({ accuracy: undefined }), "u", NOW)?.accuracy).toBeNull();
  });

  it("rejette des coordonnées hors bornes, non finies, ou un compte vide", () => {
    for (const bad of [{ latitude: 90.1 }, { latitude: -91 }, { longitude: 180.1 }, { longitude: -181 }, { latitude: NaN }, { longitude: Infinity }]) {
      expect(toLocationDoc(fix(bad), "u", NOW)).toBeNull();
    }
    expect(toLocationDoc(fix(), "", NOW)).toBeNull();
    expect(toLocationDoc(fix({ latitude: 90, longitude: -180 }), "u", NOW)).not.toBeNull();
  });

  it("ne produit que les champs autorisés par les règles", () => {
    expect(Object.keys(toLocationDoc(fix(), "u", NOW)!).sort()).toEqual(["accuracy", "driverId", "heading", "lat", "lng", "speed"]);
  });
});

describe("shouldSend", () => {
  const doc = (over: Partial<LocationDoc> = {}): LocationDoc => ({ driverId: "u", lat: 48.85661, lng: 2.35222, heading: 90, speed: 5, accuracy: 10, ...over });
  const last: SentState = { lat: 48.85661, lng: 2.35222, heading: 90, at: NOW };
  // ~11 m vers le nord
  const moved = { lat: 48.85671 };

  it("premier relevé : envoyé", () => expect(shouldSend(null, doc(), NOW)).toBe(true));

  it("jamais avant 4 s, même si on a beaucoup bougé", () => {
    expect(shouldSend(last, doc({ lat: 48.9 }), NOW + 3_999)).toBe(false);
    expect(shouldSend(last, doc({ lat: 48.9 }), NOW + 4_000)).toBe(true);
  });

  it("après 4 s : déplacement d'au moins 10 m, ou cap > 20°", () => {
    expect(distanceMeters(last, { ...last, ...moved })).toBeGreaterThan(10);
    expect(shouldSend(last, doc(moved), NOW + 5_000)).toBe(true);
    expect(shouldSend(last, doc({ lat: 48.85665 }), NOW + 5_000)).toBe(false); // ~4 m
    expect(shouldSend(last, doc({ heading: 111 }), NOW + 5_000)).toBe(true);
    expect(shouldSend(last, doc({ heading: 110 }), NOW + 5_000)).toBe(false);
  });

  it("cap : passage par le nord (350 -> 10 = 20°) et valeurs absentes", () => {
    const l = { ...last, heading: 350 };
    expect(shouldSend(l, doc({ heading: 10 }), NOW + 5_000)).toBe(false);
    expect(shouldSend(l, doc({ heading: 12 }), NOW + 5_000)).toBe(true);
    expect(shouldSend({ ...last, heading: null }, doc({ heading: 200 }), NOW + 5_000)).toBe(false);
  });

  it("à l'arrêt : signe de vie après 30 s, pas avant (au plus ~2 écritures par minute)", () => {
    expect(shouldSend(last, doc(), NOW + HEARTBEAT_INTERVAL_MS - 1)).toBe(false);
    expect(shouldSend(last, doc(), NOW + HEARTBEAT_INTERVAL_MS)).toBe(true);
  });

  it("horloge reculée : n'empêche jamais le partage", () => {
    expect(shouldSend(last, doc(), NOW - 60_000)).toBe(true);
  });
});

describe("trackingWindowOpen", () => {
  const base = { status: "assigned", trackingOpensAt: undefined as unknown, reservationDate: undefined as unknown };

  it("course démarrée : toujours ouvert", () => {
    expect(trackingWindowOpen({ ...base, status: "in_progress", trackingOpensAt: ts(NOW + 3_600_000) }, NOW)).toBe(true);
  });

  it("trackingOpensAt (écrit par le serveur) prime sur la date de réservation", () => {
    const b = { ...base, trackingOpensAt: ts(NOW + 1_000), reservationDate: ts(NOW - 5 * 3_600_000) };
    expect(trackingWindowOpen(b, NOW)).toBe(false);
    expect(trackingWindowOpen(b, NOW + 1_000)).toBe(true);
    const c = { ...base, trackingOpensAt: ts(NOW - 1_000), reservationDate: ts(NOW + 24 * 3_600_000) };
    expect(trackingWindowOpen(c, NOW)).toBe(true);
    expect(trackingWindowOpen({ ...base, trackingOpensAt: new Date(NOW + 5_000) }, NOW)).toBe(false);
  });

  it("sans trackingOpensAt : reservationDate Timestamp - 60 min", () => {
    const depart = NOW + 90 * 60_000;
    expect(trackingWindowOpen({ ...base, reservationDate: ts(depart) }, NOW)).toBe(false);
    expect(trackingWindowOpen({ ...base, reservationDate: ts(depart) }, NOW + 30 * 60_000)).toBe(true);
    expect(trackingWindowOpen({ ...base, reservationDate: ts(depart) }, NOW + 29 * 60_000)).toBe(false);
  });

  it("reservationDate en chaîne ISO sans fuseau : heure murale de Paris (été et hiver)", () => {
    // 15 juillet 10:00 Paris = 08:00Z -> ouverture 07:00Z
    const summer = { ...base, reservationDate: "2026-07-15T10:00" };
    expect(trackingWindowOpen(summer, Date.UTC(2026, 6, 15, 6, 59))).toBe(false);
    expect(trackingWindowOpen(summer, Date.UTC(2026, 6, 15, 7, 0))).toBe(true);
    // 20 décembre 10:00 Paris = 09:00Z -> ouverture 08:00Z
    const winter = { ...base, reservationDate: "2026-12-20T10:00:00" };
    expect(trackingWindowOpen(winter, Date.UTC(2026, 11, 20, 7, 59))).toBe(false);
    expect(trackingWindowOpen(winter, Date.UTC(2026, 11, 20, 8, 0))).toBe(true);
    expect(trackingWindowOpen({ ...base, reservationDate: "2026-12-20 10:00" }, Date.UTC(2026, 11, 20, 7, 59))).toBe(false);
  });

  it("reservationDate ISO avec fuseau : instant absolu", () => {
    const b = { ...base, reservationDate: "2026-12-20T10:00:00Z" };
    expect(trackingWindowOpen(b, Date.UTC(2026, 11, 20, 8, 59))).toBe(false);
    expect(trackingWindowOpen(b, Date.UTC(2026, 11, 20, 9, 0))).toBe(true);
    expect(trackingWindowOpen({ ...base, reservationDate: "2026-12-20T10:00:00+01:00" }, Date.UTC(2026, 11, 20, 7, 59))).toBe(false);
  });

  it("date absente ou illisible : ouvert (comme le serveur)", () => {
    for (const reservationDate of [undefined, null, "", "demain matin", "2026-02-31T10:00", "2026-13-01T10:00", 12, {}, NaN]) {
      expect(trackingWindowOpen({ ...base, reservationDate }, NOW)).toBe(true);
    }
    // trackingOpensAt non daté (chaîne) : ignoré comme dans les règles, repli sur la date
    expect(trackingWindowOpen({ ...base, trackingOpensAt: "2099-01-01T00:00:00Z", reservationDate: "2026-12-12T09:00" }, NOW)).toBe(true);
  });

  it("accepte un instant (Date) comme horloge", () => {
    expect(trackingWindowOpen({ ...base, reservationDate: ts(NOW + 2 * 3_600_000) }, new Date(NOW))).toBe(false);
  });
});

describe("pickTrackedRide / nextOpeningMs", () => {
  const ride = (id: string, over: Partial<TrackedBooking> = {}): TrackedBooking => ({
    id,
    status: "assigned",
    driverId: "me",
    trackingOpensAt: ts(NOW - 1_000),
    reservationDate: undefined,
    ...over,
  });

  it("aucune course, course d'un autre, statut non suivi : rien", () => {
    expect(pickTrackedRide([], "me", NOW)).toBeNull();
    expect(pickTrackedRide([ride("a", { driverId: "autre" })], "me", NOW)).toBeNull();
    expect(pickTrackedRide([ride("a", { status: "completed" })], "me", NOW)).toBeNull();
    expect(pickTrackedRide([ride("a")], "", NOW)).toBeNull();
  });

  it("fenêtre fermée : rien ; la prochaine ouverture est connue", () => {
    const later = ride("a", { trackingOpensAt: ts(NOW + 5 * 60_000) });
    expect(pickTrackedRide([later], "me", NOW)).toBeNull();
    expect(nextOpeningMs([later], "me", NOW)).toBe(NOW + 5 * 60_000);
    expect(nextOpeningMs([later, ride("b", { trackingOpensAt: ts(NOW + 60_000) })], "me", NOW)).toBe(NOW + 60_000);
    expect(nextOpeningMs([ride("a")], "me", NOW)).toBeNull();
    expect(nextOpeningMs([ride("a", { driverId: "autre", trackingOpensAt: ts(NOW + 1) })], "me", NOW)).toBeNull();
  });

  it("la course démarrée passe avant les autres, sinon la plus proche du départ", () => {
    const a = ride("a", { trackingOpensAt: ts(NOW - 10_000) });
    const b = ride("b", { trackingOpensAt: ts(NOW - 20_000) });
    const c = ride("c", { status: "in_progress", trackingOpensAt: undefined });
    expect(pickTrackedRide([a, b], "me", NOW)?.id).toBe("b");
    expect(pickTrackedRide([a, b, c], "me", NOW)?.id).toBe("c");
  });

  it("hydrateTrackedBooking tolère des données invalides", () => {
    expect(hydrateTrackedBooking("x", null)).toEqual({ id: "x", status: "", driverId: "", trackingOpensAt: undefined, reservationDate: undefined });
    expect(hydrateTrackedBooking("x", { status: 3, driverId: ["a"] })).toMatchObject({ status: "", driverId: "" });
  });
});

describe("isPermissionDenied", () => {
  it("reconnaît seulement permission-denied", () => {
    expect(isPermissionDenied({ code: "permission-denied" })).toBe(true);
    expect(isPermissionDenied({ code: "unavailable" })).toBe(false);
    expect(isPermissionDenied(new Error("permission-denied"))).toBe(false);
    expect(isPermissionDenied(null)).toBe(false);
  });
});
