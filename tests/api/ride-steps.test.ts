// Lot M3d-2 : étape affichée d'une course, déduite des dates serveur (fonction pure).
import { describe, expect, it } from "vitest";
import { rideStep, rideStepLabel, trackingOpensAtMs } from "@/lib/rides/steps";

const DATE = { toMillis: () => 1 };

describe("rideStep / rideStepLabel", () => {
  it("in_progress l'emporte sur les dates", () => {
    const b = { status: "in_progress", driverEnRouteAt: DATE, driverArrivedAt: DATE };
    expect(rideStep(b)).toBe("in_progress");
    expect(rideStepLabel(b)).toBe("En course");
  });
  it("assigned : arrivé > en route > acceptée", () => {
    expect(rideStepLabel({ status: "assigned", driverEnRouteAt: DATE, driverArrivedAt: DATE })).toBe("Chauffeur arrivé");
    expect(rideStepLabel({ status: "assigned", driverArrivedAt: DATE })).toBe("Chauffeur arrivé");
    expect(rideStepLabel({ status: "assigned", driverEnRouteAt: DATE })).toBe("Chauffeur en route");
    expect(rideStepLabel({ status: "assigned" })).toBe("Acceptée");
  });
  it("dates à null (course libérée) : acceptée", () => {
    expect(rideStep({ status: "assigned", driverEnRouteAt: null, driverArrivedAt: null })).toBe("accepted");
  });
  it("autres statuts ou valeur absente : aucune étape", () => {
    for (const status of ["awaiting_driver", "pending", "cancelled", "completed", "completed_by_driver", undefined]) {
      expect(rideStep({ status, driverEnRouteAt: DATE })).toBeNull();
    }
    expect(rideStep(null)).toBeNull();
    expect(rideStepLabel(undefined)).toBeNull();
  });
  it("trackingOpensAtMs lit un Timestamp, sinon null", () => {
    expect(trackingOpensAtMs({ trackingOpensAt: { toMillis: () => 42 } })).toBe(42);
    expect(trackingOpensAtMs({ trackingOpensAt: "x" })).toBeNull();
    expect(trackingOpensAtMs(null)).toBeNull();
  });
});
