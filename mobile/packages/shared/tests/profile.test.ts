import { describe, expect, it } from "vitest";
import { authErrorMessage } from "../src/authErrors";

import { resolveDriverGate } from "../src/driverGate";

describe("resolveDriverGate", () => {
  it("chauffeur actif -> accueil", () => {
    expect(resolveDriverGate("driver", "active")).toEqual({ kind: "active" });
  });
  it("en attente de validation", () => {
    expect(resolveDriverGate("driver", "pending")).toEqual({ kind: "pending" });
  });
  it("refusé, suspendu ou statut inconnu -> bloqué", () => {
    expect(resolveDriverGate("driver", "suspended")).toEqual({ kind: "blocked", status: "suspended" });
    expect(resolveDriverGate("driver", "rejected")).toEqual({ kind: "blocked", status: "rejected" });
    expect(resolveDriverGate("driver", "deleted")).toEqual({ kind: "blocked", status: "deleted" });
  });
  it("sans rôle driver ou sans fiche chauffeur -> compte non chauffeur", () => {
    expect(resolveDriverGate("client", "active")).toEqual({ kind: "not-driver" });
    expect(resolveDriverGate(undefined, undefined)).toEqual({ kind: "not-driver" });
    expect(resolveDriverGate("driver", undefined)).toEqual({ kind: "not-driver" });
    expect(resolveDriverGate("admin", "active")).toEqual({ kind: "not-driver" });
  });
});

describe("authErrorMessage", () => {
  it("traduit les erreurs Firebase en français sans révéler si le compte existe", () => {
    expect(authErrorMessage({ code: "auth/user-not-found" })).toBe(authErrorMessage({ code: "auth/wrong-password" }));
    expect(authErrorMessage({ code: "auth/account-exists-with-different-credential" })).toMatch(/méthode habituelle/);
    expect(authErrorMessage({ code: "auth/inconnu" })).toMatch(/Réessayez/);
  });
});
