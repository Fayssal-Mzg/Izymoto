import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LocationDoc, RawFix } from "@izymoto/shared";

vi.mock("@izymoto/shared", () => import("../../../packages/shared/src/location"));

import {
  IMPRECISE_AFTER,
  LocationWriter,
  MAX_CONSECUTIVE_DENIALS,
  WRITE_TIMEOUT_MS,
  isLocationLocked,
  setLocationLocked,
  type Quality,
} from "../src/location/writer";

const T0 = Date.UTC(2026, 11, 12, 10, 0, 0);
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

interface H {
  w: LocationWriter;
  clock: { now: number };
  writes: { id: string; doc: LocationDoc; d: ReturnType<typeof deferred<void>> }[];
  tracked: { value: boolean };
  denied: string[];
  qualities: Quality[];
  timers: { fn: () => void; ms: number; cancelled: boolean }[];
  fix: (over?: Partial<RawFix>) => RawFix;
}

function make(): H {
  const clock = { now: T0 };
  const writes: H["writes"] = [];
  const tracked = { value: true };
  const denied: string[] = [];
  const qualities: Quality[] = [];
  const timers: H["timers"] = [];
  const w = new LocationWriter({
    write: (id, doc) => {
      const d = deferred<void>();
      writes.push({ id, doc, d });
      return d.promise;
    },
    now: () => clock.now,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    },
    isTracked: () => tracked.value,
    onDenied: (id) => void denied.push(id),
    onQuality: (q) => void qualities.push(q),
  });
  w.setContext({ bookingId: "b1", uid: "me" });
  const fix = (over: Partial<RawFix> = {}): RawFix => ({ latitude: 48.8566, longitude: 2.3522, heading: 90, speed: 5, accuracy: 10, timestamp: clock.now - 500, ...over });
  return { w, clock, writes, tracked, denied, qualities, timers, fix };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const denial = () => Object.assign(new Error("denied"), { code: "permission-denied" });

describe("LocationWriter", () => {
  let h: H;
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    h = make();
  });

  it("sans contexte : rien n'est écrit", async () => {
    h.w.setContext(null);
    await h.w.handle(h.fix());
    expect(h.writes).toHaveLength(0);
  });

  it("écrit un document conforme au nom du compte et de la course du contexte", async () => {
    const p = h.w.handle(h.fix());
    expect(h.writes[0]?.id).toBe("b1");
    expect(h.writes[0]?.doc.driverId).toBe("me");
    h.writes[0]!.d.resolve();
    await p;
  });

  it("une seule écriture en vol", async () => {
    const p = h.w.handle(h.fix());
    h.clock.now += 40_000;
    await h.w.handle(h.fix({ latitude: 48.9 }));
    expect(h.writes).toHaveLength(1);
    h.writes[0]!.d.resolve();
    await p;
  });

  it("la cadence se mesure depuis la CONFIRMATION de l'écriture, pas son lancement", async () => {
    const p = h.w.handle(h.fix());
    h.clock.now += 3_900; // écriture lente : confirmée à T0 + 3,9 s
    h.writes[0]!.d.resolve();
    await p;
    h.clock.now += 3_900; // 7,8 s après le lancement, mais 3,9 s après la confirmation : trop tôt
    await h.w.handle(h.fix({ latitude: 48.9 }));
    expect(h.writes).toHaveLength(1);
    h.clock.now += 200; // 4,1 s après la confirmation
    const p2 = h.w.handle(h.fix({ latitude: 48.9 }));
    expect(h.writes).toHaveLength(2);
    h.writes[1]!.d.resolve();
    await p2;
  });

  it("hors ligne : après 10 s l'écriture ne bloque plus, sa réponse tardive est ignorée", async () => {
    const p = h.w.handle(h.fix());
    expect(h.timers[0]?.ms).toBe(WRITE_TIMEOUT_MS);
    h.clock.now += WRITE_TIMEOUT_MS;
    h.timers[0]!.fn();
    const p2 = h.w.handle(h.fix({ latitude: 48.9 }));
    expect(h.writes).toHaveLength(2);
    // réponse tardive de la première : ne touche pas à l'état de la seconde
    h.clock.now += 5_000;
    h.writes[0]!.d.resolve();
    await p;
    await h.w.handle(h.fix({ latitude: 49 })); // la seconde est toujours en vol
    expect(h.writes).toHaveLength(2);
    h.writes[1]!.d.resolve();
    await p2;
  });

  it("refus alors que la course est encore suivie : le relevé est sauté, pas d'arrêt", async () => {
    const p = h.w.handle(h.fix());
    h.writes[0]!.d.reject(denial());
    await p;
    expect(h.denied).toEqual([]);
  });

  it("refus confirmé par le contrôleur (course plus suivie) : arrêt", async () => {
    h.tracked.value = false;
    const p = h.w.handle(h.fix());
    h.writes[0]!.d.reject(denial());
    await p;
    expect(h.denied).toEqual(["b1"]);
  });

  it("refus répétés alors que la course semble suivie : arrêt après le plafond (pas de boucle)", async () => {
    for (let i = 0; i < MAX_CONSECUTIVE_DENIALS; i++) {
      h.clock.now += 60_000;
      const p = h.w.handle(h.fix({ latitude: 48.8566 + i }));
      h.writes[i]!.d.reject(denial());
      await p;
    }
    expect(h.denied).toEqual(["b1"]);
  });

  it("un succès remet le compteur de refus à zéro", async () => {
    for (let i = 0; i < MAX_CONSECUTIVE_DENIALS - 1; i++) {
      h.clock.now += 60_000;
      const p = h.w.handle(h.fix({ latitude: 48.8566 + i }));
      h.writes[i]!.d.reject(denial());
      await p;
    }
    h.clock.now += 60_000;
    const ok = h.w.handle(h.fix({ latitude: 47 }));
    h.writes.at(-1)!.d.resolve();
    await ok;
    for (let i = 0; i < MAX_CONSECUTIVE_DENIALS - 1; i++) {
      h.clock.now += 60_000;
      const p = h.w.handle(h.fix({ latitude: 46 + i }));
      h.writes.at(-1)!.d.reject(denial());
      await p;
    }
    expect(h.denied).toEqual([]);
  });

  it("autre erreur (réseau) : jamais d'arrêt", async () => {
    h.tracked.value = false;
    const p = h.w.handle(h.fix());
    h.writes[0]!.d.reject(Object.assign(new Error("x"), { code: "unavailable" }));
    await p;
    expect(h.denied).toEqual([]);
  });

  it("changement de contexte pendant l'écriture : réponse ignorée", async () => {
    const p = h.w.handle(h.fix());
    h.w.setContext({ bookingId: "b2", uid: "me" });
    h.tracked.value = false;
    h.writes[0]!.d.reject(denial());
    await p;
    expect(h.denied).toEqual([]);
  });

  it("relevés imprécis consécutifs : « imprécis » signalé, rien n'est envoyé ; un bon relevé le lève", async () => {
    for (let i = 0; i < IMPRECISE_AFTER; i++) await h.w.handle(h.fix({ accuracy: 900 }));
    expect(h.writes).toHaveLength(0);
    expect(h.qualities).toEqual(["imprecise"]);
    const p = h.w.handle(h.fix());
    expect(h.qualities).toEqual(["imprecise", "ok"]);
    h.writes[0]!.d.resolve();
    await p;
    await flush();
  });

  it("deux relevés imprécis seulement : pas d'alerte", async () => {
    for (let i = 0; i < IMPRECISE_AFTER - 1; i++) await h.w.handle(h.fix({ accuracy: 900 }));
    expect(h.qualities).toEqual([]);
  });

  it("verrou de déconnexion", () => {
    expect(isLocationLocked()).toBe(false);
    setLocationLocked(true);
    expect(isLocationLocked()).toBe(true);
    setLocationLocked(false);
  });
});
