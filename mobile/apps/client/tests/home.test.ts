import { describe, expect, it } from "vitest";
import { LOCATION_EXPLANATION, LOCATION_PERMISSION_TEXT, manualEntryMessage, nextLocationStep } from "../src/home/locationFlow";
import { MAP_UNAVAILABLE_TEXT, mapMode } from "../src/home/mapSupport";
import { MENU_ITEMS, PARIS_CENTER, SHORTCUTS, findShortcut, shortcutAction } from "../src/home/shortcuts";

describe("autorisation de position", () => {
  it("accordée : prête, sans écran", () => {
    expect(nextLocationStep({ granted: true, canAskAgain: true })).toBe("ready");
    expect(nextLocationStep({ granted: true, canAskAgain: false })).toBe("ready");
  });
  it("non décidée : écran d'explication avant la fenêtre système", () => {
    expect(nextLocationStep({ granted: false, canAskAgain: true })).toBe("explain");
  });
  it("refus définitif : saisie manuelle", () => {
    expect(nextLocationStep({ granted: false, canAskAgain: false })).toBe("manual");
  });
  it("message de saisie manuelle seulement sans position", () => {
    expect(manualEntryMessage("ready")).toBeNull();
    expect(manualEntryMessage("manual")).toContain("saisissez votre départ");
    expect(manualEntryMessage("explain")).toContain("saisissez votre départ");
  });
  it("textes en français, premier plan seulement", () => {
    expect(LOCATION_EXPLANATION.title).toBe("Pour vous localiser au départ");
    expect(LOCATION_PERMISSION_TEXT).toContain("vous localiser au départ");
    expect(`${LOCATION_EXPLANATION.body}`).toContain("pas suivie en arrière-plan");
  });
});

describe("carte : disponibilité", () => {
  it("Android sans clé : fond neutre", () => {
    expect(mapMode({ os: "android", androidKeyConfigured: false })).toBe("unavailable");
  });
  it("Android avec clé : carte", () => {
    expect(mapMode({ os: "android", androidKeyConfigured: true })).toBe("native");
  });
  it("iOS : Apple Maps, sans clé", () => {
    expect(mapMode({ os: "ios", androidKeyConfigured: false })).toBe("native");
  });
  it("autre plateforme : fond neutre", () => {
    expect(mapMode({ os: "web", androidKeyConfigured: true })).toBe("unavailable");
    expect(MAP_UNAVAILABLE_TEXT).not.toMatch(/http|izymoto\.com/);
  });
});

describe("raccourcis", () => {
  it("six puces dans l'ordre de la charte", () => {
    expect(SHORTCUTS.map((s) => s.label)).toEqual(["Domicile", "Travail", "CDG", "Orly", "Gare du Nord", "Gare de Lyon"]);
  });
  it("coordonnées plausibles en Île-de-France", () => {
    for (const s of SHORTCUTS) {
      if (s.kind !== "place") continue;
      expect(s.coordinates.latitude).toBeGreaterThan(48.5);
      expect(s.coordinates.latitude).toBeLessThan(49.2);
      expect(s.coordinates.longitude).toBeGreaterThan(2.1);
      expect(s.coordinates.longitude).toBeLessThan(2.7);
    }
    expect(PARIS_CENTER.latitude).toBeCloseTo(48.8566, 3);
  });
  it("Domicile et Travail : lieux enregistrés ; un lieu fixe devient la destination", () => {
    expect(shortcutAction(findShortcut("home")!)).toEqual({ type: "saved", kind: "home" });
    expect(shortcutAction(findShortcut("work")!)).toEqual({ type: "saved", kind: "work" });
    const cdg = shortcutAction(findShortcut("cdg")!);
    expect(cdg.type).toBe("search");
    if (cdg.type === "search") expect(cdg.destination.address).toMatch(/\b95700\b/);
  });
  it("chaque lieu fixe a une adresse avec un code postal à 5 chiffres, adressable au devis", () => {
    for (const s of SHORTCUTS) {
      if (s.kind === "place") expect(s.address).toMatch(/\b\d{5}\b/);
    }
  });
  it("identifiant inconnu : aucun raccourci", () => {
    expect(findShortcut("<script>")).toBeUndefined();
    expect(findShortcut("")).toBeUndefined();
  });
  it("menu : Mes courses, Lieux, Aide, Compte ; tous les écrans sont prêts (M4f)", () => {
    expect(MENU_ITEMS.map((m) => m.label)).toEqual(["Mes courses", "Lieux", "Aide", "Compte"]);
    expect(MENU_ITEMS.filter((m) => m.ready).map((m) => m.id)).toEqual(["mes-courses", "lieux", "aide", "compte"]);
    for (const m of MENU_ITEMS) expect(m.path).toMatch(/^\/[a-z-]+$/);
  });
});
