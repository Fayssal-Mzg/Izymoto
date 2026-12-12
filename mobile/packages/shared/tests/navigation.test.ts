import { describe, expect, it } from "vitest";
import { cleanAddress, googleMapsUrl, navigationTarget, wazeUrl } from "../src/navigation";

describe("liens d'itinéraire", () => {
  const address = "12 rue de l'Écluse & co, 75011 Paris";

  it("Waze : adresse encodée, navigation lancée", () => {
    expect(wazeUrl(address)).toBe(`https://waze.com/ul?q=${encodeURIComponent(address)}&navigate=yes`);
    expect(wazeUrl(address)).not.toContain(" ");
    expect(wazeUrl(address)).toContain("%26"); // « & » ne casse pas la requête
  });

  it("Google Maps : destination encodée, mode voiture", () => {
    expect(googleMapsUrl(address)).toBe(
      `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}&travelmode=driving`
    );
  });

  it("adresse vide, absente ou trop longue : refusée", () => {
    for (const bad of ["", "   ", "\n\t", null, undefined, 42, "a".repeat(301)]) {
      expect(wazeUrl(bad)).toBeNull();
      expect(googleMapsUrl(bad)).toBeNull();
    }
  });

  it("caractères de contrôle retirés, espaces réduits", () => {
    expect(cleanAddress("  1 rue\r\nde   Paris\u0000 ")).toBe("1 rue de Paris");
  });

  it("une injection dans l'adresse reste une valeur de paramètre", () => {
    const url = wazeUrl("x&navigate=no#frag?evil=1") as string;
    expect(url.startsWith("https://waze.com/ul?q=")).toBe(true);
    expect(url.match(/&/g)).toHaveLength(1); // seulement « &navigate=yes »
    expect(url).not.toContain("#");
  });
});

describe("destination selon l'avancement", () => {
  const ride = { depart: "Gare du Nord, Paris", arrivee: "Aéroport Roissy-CDG" };
  it("départ si assigned, arrivée si in_progress", () => {
    expect(navigationTarget({ ...ride, status: "assigned" })).toEqual({ label: "Départ", address: "Gare du Nord, Paris" });
    expect(navigationTarget({ ...ride, status: "in_progress" })).toEqual({ label: "Arrivée", address: "Aéroport Roissy-CDG" });
  });
  it("aucun itinéraire hors course en cours", () => {
    for (const status of ["awaiting_driver", "completed_by_driver", "completed", "cancelled", ""]) {
      expect(navigationTarget({ ...ride, status })).toBeNull();
    }
  });
  it("adresse absente : pas d'itinéraire", () => {
    expect(navigationTarget({ depart: "", arrivee: "x", status: "assigned" })).toBeNull();
  });
});

describe("demi-substituts UTF-16 isolés", () => {
  it("retirés : ni exception, ni caractère invalide ; les paires valides (emoji) restent", () => {
    expect(cleanAddress("12 rue \uD800 Paris")).toBe("12 rue Paris");
    expect(cleanAddress("12 rue \uDC00 Paris")).toBe("12 rue Paris");
    expect(cleanAddress("\uD83C\uDFCD Paris")).toBe("\uD83C\uDFCD Paris");
    expect(() => wazeUrl("x\uD800")).not.toThrow();
    expect(wazeUrl("\uD800")).toBeNull();
    expect(googleMapsUrl("a\uDC00b")).toContain("destination=ab");
  });
});
