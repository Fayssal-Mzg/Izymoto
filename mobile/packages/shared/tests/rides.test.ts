import { describe, expect, it } from "vitest";
import {
  availableOptions,
  apiErrorMessage,
  formatCents,
  formatDistance,
  formatEuros,
  formatRideDate,
  GENERIC_ERROR,
  hydrateActiveRide,
  hydrateHistoryRide,
  hydratePoolRide,
  isMyActiveRide,
  listenErrorMessage,
  mergeDriverRides,
  RIDE_ACTION_PATH,
  rideStatusLabel,
  rideStep,
  rideStepLabel,
  telUrl,
  toDate,
  validateReleaseReason,
} from "../src/rides";
import { ApiError } from "../src/apiClient";

describe("actions proposées selon le statut", () => {
  it("offre du pool : accepter ou masquer, jamais démarrer", () => {
    expect(availableOptions("pool", null)).toEqual(["accept", "hide"]);
  });
  it("assigned acceptée : itinéraire, en route, libérer", () => {
    expect(availableOptions("active", "assigned")).toEqual(["navigate", "en_route", "release"]);
    expect(availableOptions("active", "assigned", "accepted")).toEqual(["navigate", "en_route", "release"]);
  });
  it("assigned en route : itinéraire, arrivé, libérer", () => {
    expect(availableOptions("active", "assigned", "en_route")).toEqual(["navigate", "arrived", "release"]);
  });
  it("assigned arrivé : itinéraire, démarrer, libérer", () => {
    expect(availableOptions("active", "assigned", "arrived")).toEqual(["navigate", "start", "release"]);
  });
  it("in_progress ignore l'étape", () => {
    for (const st of [null, "accepted", "en_route", "arrived", "in_progress"] as const) {
      expect(availableOptions("active", "in_progress", st)).toEqual(["navigate", "complete"]);
    }
  });
  it("pool ignore l'étape", () => {
    expect(availableOptions("pool", null, "arrived")).toEqual(["accept", "hide"]);
  });
  it("in_progress : itinéraire, terminer seulement", () => {
    expect(availableOptions("active", "in_progress")).toEqual(["navigate", "complete"]);
  });
  it("autres statuts : aucune action", () => {
    for (const s of ["completed_by_driver", "completed", "cancelled", "awaiting_driver", "", null]) {
      for (const st of [undefined, null, "accepted", "en_route", "arrived"] as const) {
        expect(availableOptions("active", s, st)).toEqual([]);
      }
    }
  });
});

describe("motif de libération", () => {
  it("obligatoire", () => {
    expect(validateReleaseReason("   ").ok).toBe(false);
    expect(validateReleaseReason("").ok).toBe(false);
  });
  it("500 caractères au plus", () => {
    expect(validateReleaseReason("a".repeat(500)).ok).toBe(true);
    expect(validateReleaseReason("a".repeat(501)).ok).toBe(false);
  });
  it("espaces retirés", () => {
    expect(validateReleaseReason("  Panne de moto ")).toEqual({ ok: true, reason: "Panne de moto" });
  });
});

describe("messages d'erreur", () => {
  it("codes serveur connus", () => {
    expect(apiErrorMessage(new ApiError(409, "ALREADY_TAKEN", "x"))).toBe("Cette course a déjà été acceptée.");
    expect(apiErrorMessage(new ApiError(409, "DRIVER_OFFLINE", "x"))).toBe("Vous devez être en service pour accepter une course.");
    expect(apiErrorMessage(new ApiError(403, "OWN_RIDE", "x"))).toBe("Vous ne pouvez pas accepter votre propre course.");
  });
  it("message du serveur repris si le code est inconnu", () => {
    expect(apiErrorMessage(new ApiError(400, "AUTRE", "Message du serveur."))).toBe("Message du serveur.");
  });
  it("session expirée et panne serveur", () => {
    expect(apiErrorMessage(new ApiError(401, undefined, "Unauthorized"))).toContain("session");
    expect(apiErrorMessage(new ApiError(500, undefined, "Erreur serveur"))).toContain("indisponible");
  });
  it("erreur réseau ou inconnue : texte générique, jamais l'erreur brute", () => {
    expect(apiErrorMessage(new TypeError("Network request failed"))).toBe(GENERIC_ERROR);
    expect(apiErrorMessage("boom")).toBe(GENERIC_ERROR);
    expect(apiErrorMessage(null)).toBe(GENERIC_ERROR);
  });
  it("écoute refusée : message hors service, jamais le texte du SDK", () => {
    const denied = listenErrorMessage({ code: "permission-denied", message: "Missing or insufficient permissions." });
    expect(denied.kind).toBe("denied");
    expect(denied.message).toBe("Passez en service pour voir les courses.");
    const other = listenErrorMessage(new Error("unavailable"));
    expect(other.kind).toBe("other");
    expect(other.message).not.toContain("unavailable");
  });
});

describe("lecture des documents", () => {
  it("dates : Timestamp, Date, { seconds }, invalides", () => {
    const d = new Date("2026-12-14T09:30:00Z");
    expect(toDate({ toDate: () => d })?.getTime()).toBe(d.getTime());
    expect(toDate(d)?.getTime()).toBe(d.getTime());
    expect(toDate({ seconds: 1_800_000_000 })?.getTime()).toBe(1_800_000_000_000);
    expect(toDate("2026-12-14")).toBeNull();
    expect(toDate(null)).toBeNull();
    expect(toDate(new Date("x"))).toBeNull();
  });

  it("entrée du pool : liste blanche, part chauffeur du serveur, aucune donnée personnelle", () => {
    const ride = hydratePoolRide("abc12345xyz", {
      reservationId: "CMD-1",
      departZone: "Paris 11e",
      arriveeZone: "Aéroport d'Orly",
      distance: 18,
      duree: 30,
      prix: 76,
      driverShareCents: 6080,
      prioriteReservation: true,
      name: "Camille",
      phone: "+33600000000",
      depart: "1 rue Secrète",
    });
    expect(ride).toMatchObject({ id: "abc12345xyz", departZone: "Paris 11e", prix: 76, driverShareCents: 6080, prioriteReservation: true });
    expect(JSON.stringify(ride)).not.toMatch(/Camille|600000000|Secrète/);
  });

  it("part chauffeur absente : jamais recalculée par l'appli", () => {
    expect(hydratePoolRide("a", { prix: 100 }).driverShareCents).toBeNull();
    expect(hydrateHistoryRide("a", { prix: 100 }).driverShareCents).toBeNull();
    expect(formatCents(null)).toBe("—");
  });

  it("données illisibles : valeurs neutres", () => {
    expect(hydratePoolRide("abcdefghij", "n'importe quoi")).toMatchObject({ reservationId: "abcdefgh", departZone: "", prix: 0 });
    expect(hydrateActiveRide("a", null)).toMatchObject({ status: "", phone: "", depart: "" });
  });
});

describe("fusion des courses (comme subscribeDriverRides)", () => {
  const active = (id: string, status: string, date: string) => hydrateActiveRide(id, { status, reservationDate: new Date(date) });
  const history = (id: string, date: string, status = "completed") =>
    hydrateHistoryRide(id, { status, reservationDate: new Date(date), createdAt: new Date(date) });

  it("l'historique ne répète pas les courses en cours", () => {
    const merged = mergeDriverRides([active("a", "assigned", "2026-12-20")], [history("a", "2026-12-20", "assigned"), history("b", "2026-12-01")]);
    expect(merged.active.map((r) => r.id)).toEqual(["a"]);
    expect(merged.history.map((r) => r.id)).toEqual(["b"]);
  });
  it("en cours d'abord, puis les plus proches ; historique du plus récent au plus ancien", () => {
    const merged = mergeDriverRides(
      [active("late", "assigned", "2026-12-30"), active("soon", "assigned", "2026-12-15"), active("now", "in_progress", "2026-12-14")],
      [history("old", "2026-11-01"), history("new", "2026-12-10")]
    );
    expect(merged.active.map((r) => r.id)).toEqual(["now", "soon", "late"]);
    expect(merged.history.map((r) => r.id)).toEqual(["new", "old"]);
  });
});

describe("affichage", () => {
  it("prix et distance", () => {
    expect(formatEuros(46)).toBe("46,00 €");
    expect(formatCents(3680)).toBe("36,80 €");
    expect(formatDistance(17.6)).toBe("18 km");
    expect(formatDistance(null)).toBe("");
  });
  it("date en français, heure de Paris", () => {
    const text = formatRideDate(new Date("2026-12-14T08:30:00Z"));
    expect(text).toContain("09:30");
    expect(formatRideDate(null)).toBe("Date à confirmer");
  });
  it("libellés de statut", () => {
    expect(rideStatusLabel("assigned")).toBe("À démarrer");
    expect(rideStatusLabel("completed_by_driver")).toBe("Terminée");
    expect(rideStatusLabel("zzz")).toBe("Statut inconnu");
  });
  it("lien d'appel : chiffres seulement", () => {
    expect(telUrl("+33 6 49 50 25 25")).toBe("tel:+33649502525");
    expect(telUrl("06.49.50.25.25")).toBe("tel:0649502525");
    expect(telUrl("")).toBeNull();
    expect(telUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("ma course en cours (détail)", () => {
  const mine = (over: Record<string, unknown> = {}) => hydrateActiveRide("abc", { driverId: "u1", status: "assigned", ...over });
  it("seule une course attribuée à moi, assigned ou in_progress, est la mienne", () => {
    expect(isMyActiveRide(mine(), "u1")).toBe(true);
    expect(isMyActiveRide(mine({ status: "in_progress" }), "u1")).toBe(true);
  });
  it("autre chauffeur, statut terminé ou absent, uid vide : non disponible", () => {
    expect(isMyActiveRide(mine({ driverId: "u2" }), "u1")).toBe(false);
    expect(isMyActiveRide(mine({ driverId: "" }), "")).toBe(false);
    expect(isMyActiveRide(mine({ status: "completed" }), "u1")).toBe(false);
    expect(isMyActiveRide(mine({ status: "awaiting_driver" }), "u1")).toBe(false);
    expect(isMyActiveRide(null, "u1")).toBe(false);
  });
});

describe("dates invalides", () => {
  it("seconds non fini ou hors plage : null, jamais Invalid Date", () => {
    for (const seconds of [NaN, Infinity, -Infinity, 1e20]) expect(toDate({ seconds })).toBeNull();
    expect(formatRideDate(new Date("x"))).toBe("Date à confirmer");
  });
});

describe("étapes en route / arrivé (M3d)", () => {
  const at = new Date("2026-12-12T10:00:00Z");
  const r = (status: string, enRouteAt: Date | null, arrivedAt: Date | null) => ({ status, enRouteAt, arrivedAt });
  it("rideStep suit les dates et le statut", () => {
    expect(rideStep(null)).toBeNull();
    expect(rideStep(r("assigned", null, null))).toBe("accepted");
    expect(rideStep(r("assigned", at, null))).toBe("en_route");
    expect(rideStep(r("assigned", at, at))).toBe("arrived");
    expect(rideStep(r("assigned", null, at))).toBe("arrived");
    expect(rideStep(r("in_progress", at, at))).toBe("in_progress");
    expect(rideStep(r("completed", at, at))).toBeNull();
    expect(rideStep(r("awaiting_driver", null, null))).toBeNull();
  });
  it("rideStepLabel", () => {
    expect(rideStepLabel(r("assigned", null, null))).toBe("Acceptée");
    expect(rideStepLabel(r("assigned", at, null))).toBe("En route");
    expect(rideStepLabel(r("assigned", at, at))).toBe("Arrivé");
    expect(rideStepLabel(r("in_progress", null, null))).toBe("En course");
    expect(rideStepLabel(r("cancelled", null, null))).toBeNull();
  });
  it("hydrateActiveRide lit driverEnRouteAt / driverArrivedAt, tolère les valeurs invalides", () => {
    const ok = hydrateActiveRide("b1", { status: "assigned", driverEnRouteAt: { seconds: 1765533600 }, driverArrivedAt: { toDate: () => at } });
    expect(ok.enRouteAt?.getTime()).toBe(1765533600000);
    expect(ok.arrivedAt?.getTime()).toBe(at.getTime());
    for (const bad of ["x", 12, true, {}, { seconds: "a" }, { seconds: NaN }, { toDate: () => "no" }, new Date("nope"), [], null, undefined]) {
      const h = hydrateActiveRide("b1", { status: "assigned", driverEnRouteAt: bad, driverArrivedAt: bad });
      expect(h.enRouteAt).toBeNull();
      expect(h.arrivedAt).toBeNull();
    }
    expect(hydrateActiveRide("b1", null).enRouteAt).toBeNull();
  });
  it("chemins d'action et message TOO_EARLY", () => {
    expect(RIDE_ACTION_PATH.en_route).toBe("/api/rides/en_route");
    expect(RIDE_ACTION_PATH.arrived).toBe("/api/rides/arrived");
    expect(apiErrorMessage({ status: 409, code: "TOO_EARLY", message: "x" })).toBe("Trop tôt : la course part dans plus de 3 h.");
    expect(apiErrorMessage({ status: 409, code: "BAD_STATE" })).toBe("La course n'est pas dans le bon état.");
  });
});
