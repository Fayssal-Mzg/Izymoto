import { beforeEach, describe, expect, it } from "vitest";
import { DEPART_PLACEHOLDER_LOADING, DEPART_PLACEHOLDER_MANUAL, departKeyToResolve, departPlaceholder, positionKey } from "../src/trip/departState";
import { clearDraft, draftReady, getDraft, initialWhen, setDraft } from "../src/trip/draft";
import { PIN_DEBOUNCE_MS, PIN_MIN_INTERVAL_MS, createPinSettler, distanceMeters, parsePinField, setPinned, takePinned } from "../src/trip/pin";
import { panelOutcome } from "../src/home/panelGesture";
import { laterBounds, whenPayload } from "../src/trip/when";

const POS = { latitude: 48.8556, longitude: 2.3606 };
const PLACE = { address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606, ref: { reverseId: "5b1f0a3c-1111-2222-3333-444455556666" } };

describe("départ pré-rempli par la position", () => {
  it("résout seulement sans départ, avec position, hors résolution et sans tentative sur la même position", () => {
    const base = { hasDepart: false, position: POS, lastKey: null, busy: false };
    expect(departKeyToResolve(base)).toBe(positionKey(POS));
    expect(departKeyToResolve({ ...base, hasDepart: true })).toBeNull();
    expect(departKeyToResolve({ ...base, position: null })).toBeNull();
    expect(departKeyToResolve({ ...base, busy: true })).toBeNull();
    expect(departKeyToResolve({ ...base, lastKey: positionKey(POS) })).toBeNull();
  });
  it("une position proche (~110 m) garde la même clé, une autre ville non", () => {
    expect(positionKey({ latitude: 48.85561, longitude: 2.36063 })).toBe(positionKey(POS));
    expect(positionKey({ latitude: 48.7262, longitude: 2.3652 })).not.toBe(positionKey(POS));
  });
  it("repli : invite de saisie (jamais « Ma position »), chargement pendant la résolution", () => {
    expect(departPlaceholder({ resolving: false })).toBe(DEPART_PLACEHOLDER_MANUAL);
    expect(departPlaceholder({ resolving: true })).toBe(DEPART_PLACEHOLDER_LOADING);
    expect(`${DEPART_PLACEHOLDER_MANUAL}${DEPART_PLACEHOLDER_LOADING}`).not.toMatch(/Ma position/);
  });
  it("le départ du brouillon porte la référence reverseId et l'adresse exacte", () => {
    clearDraft();
    setDraft({ depart: PLACE });
    expect(getDraft().depart?.address).toBe("10 Rue de Rivoli, 75001 Paris");
    expect(getDraft().depart?.ref).toEqual({ reverseId: PLACE.ref.reverseId });
  });
});

describe("épingle : anti-rebond et limite de débit", () => {
  // Minuterie simulée : on avance l'horloge à la main.
  function harness() {
    let t = 0;
    const pending: { at: number; fn: () => void; id: number }[] = [];
    let seq = 0;
    const timers = {
      set: (fn: () => void, ms: number) => {
        const id = ++seq;
        pending.push({ at: t + ms, fn, id });
        return id;
      },
      clear: (h: unknown) => {
        const i = pending.findIndex((p) => p.id === h);
        if (i >= 0) pending.splice(i, 1);
      },
    };
    const advance = (ms: number) => {
      const end = t + ms;
      for (;;) {
        pending.sort((a, b) => a.at - b.at);
        const next = pending[0];
        if (!next || next.at > end) break;
        pending.shift();
        t = next.at;
        next.fn();
      }
      t = end;
    };
    return { timers, advance, now: () => t };
  }

  it("aucun appel pendant le glissement, un seul à l'arrêt après ≥ 600 ms", () => {
    expect(PIN_DEBOUNCE_MS).toBeGreaterThanOrEqual(600);
    const h = harness();
    const settler = createPinSettler({ timers: h.timers, now: h.now });
    let calls = 0;
    settler.settled(() => calls++);
    h.advance(PIN_DEBOUNCE_MS - 1);
    settler.moving(); // la carte repart : l'appel programmé est annulé
    h.advance(10_000);
    expect(calls).toBe(0);
    settler.settled(() => calls++);
    h.advance(PIN_DEBOUNCE_MS - 1);
    expect(calls).toBe(0);
    h.advance(1);
    expect(calls).toBe(1);
  });
  it("plusieurs arrêts rapprochés : un seul appel (le dernier)", () => {
    const h = harness();
    const settler = createPinSettler({ timers: h.timers, now: h.now });
    const seen: number[] = [];
    for (let i = 1; i <= 5; i++) {
      settler.settled(() => seen.push(i));
      h.advance(200);
    }
    h.advance(5_000);
    expect(seen).toEqual([5]);
  });
  it("deux appels successifs espacés d'au moins l'intervalle minimal (30 par minute au plus)", () => {
    const h = harness();
    const settler = createPinSettler({ timers: h.timers, now: h.now });
    const at: number[] = [];
    settler.settled(() => at.push(h.now()));
    h.advance(PIN_DEBOUNCE_MS);
    settler.settled(() => at.push(h.now()));
    h.advance(10_000);
    expect(at).toHaveLength(2);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(PIN_MIN_INTERVAL_MS);
    expect(60_000 / PIN_MIN_INTERVAL_MS).toBeLessThanOrEqual(30);
  });
  it("déplacement négligeable et champ de route validé", () => {
    expect(distanceMeters(POS, { latitude: POS.latitude + 0.00005, longitude: POS.longitude })).toBeLessThan(15);
    expect(distanceMeters(POS, { latitude: POS.latitude + 0.001, longitude: POS.longitude })).toBeGreaterThan(100);
    expect(parsePinField("depart")).toBe("depart");
    expect(parsePinField("arrivee")).toBe("arrivee");
    expect(parsePinField("../../x")).toBe("arrivee");
    expect(parsePinField(undefined)).toBe("arrivee");
  });
  it("le retour de carte n'est lu qu'une fois", () => {
    setPinned("depart");
    expect(takePinned()).toBe("depart");
    expect(takePinned()).toBeNull();
  });
});

describe("Immédiate / Plus tard transmis à la proposition", () => {
  beforeEach(() => clearDraft());
  const now = new Date("2026-12-17T10:00:00Z");

  it("par défaut : immédiate", () => {
    expect(getDraft().mode).toBe("now");
    expect(initialWhen(getDraft(), now).mode).toBe("now");
  });
  it("« Plus tard » choisi à l'accueil arrive présélectionné, avec l'heure choisie", () => {
    const wall = new Date(Date.UTC(2026, 11, 20, 14, 30));
    setDraft({ mode: "later", later: wall });
    const init = initialWhen(getDraft(), now);
    expect(init.mode).toBe("later");
    expect(init.later.getTime()).toBe(wall.getTime());
    expect(whenPayload(init.mode, init.later)).toEqual({ mode: "later", at: "2026-12-20T14:30" });
  });
  it("heure devenue trop proche : ramenée dans les bornes du serveur", () => {
    setDraft({ mode: "later", later: new Date(Date.UTC(2026, 11, 17, 10, 5)) });
    const init = initialWhen(getDraft(), now);
    expect(init.later.getTime()).toBeGreaterThanOrEqual(laterBounds(now).min.getTime());
  });
  it("« Plus tard » sans heure : heure par défaut valide ; « Immédiate » : corps `now`", () => {
    setDraft({ mode: "later", later: null });
    expect(initialWhen(getDraft(), now).later.getTime()).toBeGreaterThanOrEqual(laterBounds(now).min.getTime());
    expect(whenPayload("now", null)).toEqual({ mode: "now" });
  });
  it("le brouillon se vide après la commande (moment compris)", () => {
    setDraft({ mode: "later", later: new Date(Date.UTC(2026, 11, 20, 14, 30)), depart: PLACE, arrivee: PLACE });
    expect(draftReady(getDraft())).toBe(true);
    clearDraft();
    expect(getDraft()).toEqual({ depart: null, arrivee: null, mode: "now", later: null });
  });
});

describe("panneau du haut : geste", () => {
  it("glisser vers le bas déplie, vers le haut replie, toucher bascule", () => {
    expect(panelOutcome(60, false)).toBe("expand");
    expect(panelOutcome(60, true)).toBe("none");
    expect(panelOutcome(-60, true)).toBe("collapse");
    expect(panelOutcome(-60, false)).toBe("none");
    expect(panelOutcome(2, false)).toBe("toggle");
    expect(panelOutcome(12, false)).toBe("none");
  });
});
