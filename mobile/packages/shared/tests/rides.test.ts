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
  rideStatusLabel,
  telUrl,
  toDate,
  validateReleaseReason,
} from "../src/rides";
import { ApiError } from "../src/apiClient";

describe("actions proposées selon le statut", () => {
  it("offre du pool : accepter ou masquer, jamais démarrer", () => {
    expect(availableOptions("pool", null)).toEqual(["accept", "hide"]);
  });
  it("assigned : itinéraire, démarrer, libérer (pas terminer)", () => {
    expect(availableOptions("active", "assigned")).toEqual(["navigate", "start", "release"]);
  });
  it("in_progress : itinéraire, terminer seulement", () => {
    expect(availableOptions("active", "in_progress")).toEqual(["navigate", "complete"]);
  });
  it("autres statuts : aucune action", () => {
    for (const s of ["completed_by_driver", "completed", "cancelled", "awaiting_driver", "", null]) {
      expect(availableOptions("active", s)).toEqual([]);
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
