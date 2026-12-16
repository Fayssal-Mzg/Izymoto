// M4d, aller-retour 1 : retour 3-D Secure, nettoyage de la dernière réservation, identifiants de finalisation.
import { beforeEach, describe, expect, it, vi } from "vitest";

const handleURLCallback = vi.hoisted(() => vi.fn());
vi.mock("@stripe/stripe-react-native", () => ({ handleURLCallback }));

import { redirectSystemPath } from "../app/+native-intent";
import { isStripeRedirect } from "../src/payment/stripeRedirect";
import { clearLastBooking, getLastBooking, setLastBooking } from "../src/payment/lastBooking";
import { parseOrderFinalized } from "../src/api/types";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

beforeEach(() => {
  handleURLCallback.mockReset();
  handleURLCallback.mockResolvedValue(true);
});

describe("retour 3-D Secure (stripe-redirect)", () => {
  it("<schéma>://stripe-redirect : remis au SDK Stripe, aucune navigation (null)", () => {
    for (const url of ["izymoto-client://stripe-redirect", "izymoto-client-staging://stripe-redirect?payment_intent=pi_1&redirect_status=succeeded", "izymoto-client-staging://stripe-redirect/", "exp://192.168.1.2:8081/--/stripe-redirect?x=1"]) {
      handleURLCallback.mockClear();
      expect(redirectSystemPath({ path: url, initial: false })).toBeNull();
      expect(handleURLCallback).toHaveBeenCalledTimes(1);
      expect(handleURLCallback).toHaveBeenCalledWith(url);
    }
  });
  it("lancement à froid par ce lien : même traitement", () => {
    expect(redirectSystemPath({ path: "izymoto-client://stripe-redirect?a=b", initial: true })).toBeNull();
    expect(handleURLCallback).toHaveBeenCalledTimes(1);
  });
  it("une erreur du SDK ne remonte pas", async () => {
    handleURLCallback.mockRejectedValue(new Error("boom"));
    expect(redirectSystemPath({ path: "izymoto-client://stripe-redirect", initial: false })).toBeNull();
    await Promise.resolve();
  });
  it("autres liens inchangés : liste blanche habituelle, chemin inconnu -> accueil, SDK jamais appelé", () => {
    for (const path of ["izymoto-client://mes-courses", "izymoto-client://inconnu", "https://izymoto.com/stripe-redirect", "izymoto-client://x/stripe-redirect", "autre-appli://stripe-redirect", "izymoto-client://stripe-redirect-evil", "izymoto-client://stripe-redirectx", "/", ""]) {
      expect(redirectSystemPath({ path, initial: false }), path).not.toBeNull();
    }
    expect(handleURLCallback).not.toHaveBeenCalled();
  });
  it("reconnaissance stricte", () => {
    expect(isStripeRedirect("izymoto-client://stripe-redirect")).toBe(true);
    for (const v of ["izymoto-client://stripe-redirectx", "izymoto-client:stripe-redirect", "https://x/stripe-redirect", 5, null, undefined, "izymoto-client://stripe-redirect".padEnd(2500, "a")]) expect(isStripeRedirect(v)).toBe(false);
  });
});

describe("dernière réservation", () => {
  it("effacée par le nettoyage local du compte (déconnexion, suppression, changement de compte)", () => {
    setLastBooking("CMD-ABC123");
    expect(getLastBooking()).toEqual({ reservationId: "CMD-ABC123" });
    const src = readFileSync(resolve(__dirname, "../src/session.tsx"), "utf8");
    const body = src.slice(src.indexOf("async function clearLocalUserData"), src.indexOf("// Session de l'appli"));
    expect(body).toMatch(/clearLastBooking\(\)/);
    // avant le retour anticipé sans identifiant de compte
    expect(body.indexOf("clearLastBooking()")).toBeLessThan(body.indexOf("if (!uid) return"));
    clearLastBooking();
    expect(getLastBooking()).toBeNull();
  });
});

describe("réponse de finalize", () => {
  it("identifiants vides ou absents refusés", () => {
    for (const bad of [{ bookingId: "", reservationId: "CMD-1" }, { bookingId: "b", reservationId: "" }, { bookingId: "b" }, { reservationId: "r" }]) {
      expect(() => parseOrderFinalized({ status: "searching", paymentStatus: "authorized", ...bad })).toThrow();
    }
    expect(parseOrderFinalized({ bookingId: "b", reservationId: "CMD-1", status: "searching", paymentStatus: "authorized" }).reservationId).toBe("CMD-1");
  });
});
