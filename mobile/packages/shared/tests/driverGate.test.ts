import { describe, expect, it } from "vitest";
import { resolveDriverGate } from "../src/driverGate";

const NOT_DRIVER = { kind: "not-driver" };

describe("resolveDriverGate — matrice rôle x fiche x statut", () => {
  const roles: unknown[] = ["driver", "client", "admin", "company_admin", "employee", "Driver", "DRIVER", " driver", "", undefined, null, 1, true, {}, ["driver"]];
  const statuses: unknown[] = ["active", "pending", "rejected", "suspended", "deleted", "inconnu", "ACTIVE", "Active", " active", "", undefined, null, 0, true, {}, ["active"]];

  for (const role of roles) {
    for (const status of statuses) {
      it(`role=${JSON.stringify(role) ?? "undefined"} statut=${JSON.stringify(status) ?? "undefined"}`, () => {
        const got = resolveDriverGate(role, status);
        if (role !== "driver" || typeof status !== "string") {
          expect(got).toEqual(NOT_DRIVER);
        } else if (status === "active") {
          expect(got).toEqual({ kind: "active" });
        } else if (status === "pending") {
          expect(got).toEqual({ kind: "pending" });
        } else {
          expect(got).toEqual({ kind: "blocked", status });
        }
      });
    }
  }

  it("seule la combinaison driver + active donne accès", () => {
    let actives = 0;
    for (const r of roles) for (const s of statuses) if (resolveDriverGate(r, s).kind === "active") actives++;
    expect(actives).toBe(1);
  });

  it("fiche chauffeur absente (statut undefined) -> compte non chauffeur, même avec le rôle driver", () => {
    expect(resolveDriverGate("driver", undefined)).toEqual(NOT_DRIVER);
  });

  it("un statut actif sans rôle driver ne donne rien (client, admin)", () => {
    expect(resolveDriverGate("client", "active")).toEqual(NOT_DRIVER);
    expect(resolveDriverGate("admin", "active")).toEqual(NOT_DRIVER);
  });

  it("insensible à la casse : non (« Active » est bloqué, pas actif)", () => {
    expect(resolveDriverGate("driver", "Active")).toEqual({ kind: "blocked", status: "Active" });
  });
});
