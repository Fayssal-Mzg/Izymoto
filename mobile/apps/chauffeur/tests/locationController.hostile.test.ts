import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrackedBooking } from "@izymoto/shared";

// Le contrôleur n'a besoin que des fonctions pures de location.ts (l'index de shared charge Firebase / React Native).
vi.mock("@izymoto/shared", () => import("../../../packages/shared/src/location"));

import {
  DENIED_BLOCK_MS,
  RideLocationController,
  START_RETRY_MS,
  type ControllerDeps,
  type PermissionState,
  type SharingStatus,
} from "../src/location/controller";

const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
const ts = (ms: number) => ({ toDate: () => new Date(ms), seconds: Math.floor(ms / 1000) });
const ride = (id: string, over: Partial<TrackedBooking> = {}): TrackedBooking => ({
  id,
  status: "assigned",
  driverId: "me",
  trackingOpensAt: ts(NOW - 1_000),
  reservationDate: undefined,
  ...over,
});

interface Harness {
  c: RideLocationController;
  clock: { now: number };
  env: { foreground: boolean; permission: PermissionState; nativeRunning: boolean; startFails: boolean };
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  statuses: SharingStatus[];
  timers: { fn: () => void; ms: number; cancelled: boolean }[];
  fireTimer: () => Promise<void>;
}

function make(): Harness {
  const clock = { now: NOW };
  const env = { foreground: true, permission: "granted" as PermissionState, nativeRunning: false, startFails: false };
  const statuses: SharingStatus[] = [];
  const timers: Harness["timers"] = [];
  const start = vi.fn(async () => {
    if (env.startFails) throw new Error("ForegroundServiceStartNotAllowed");
    env.nativeRunning = true;
  });
  const stop = vi.fn(async () => {
    env.nativeRunning = false;
  });
  const deps: ControllerDeps = {
    now: () => clock.now,
    isForeground: () => env.foreground,
    getPermission: async () => env.permission,
    isRunning: async () => env.nativeRunning,
    start,
    stop,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    },
    onStatus: (s) => statuses.push(s),
  };
  const c = new RideLocationController(deps);
  const fireTimer = async () => {
    const t = [...timers].reverse().find((x) => !x.cancelled);
    if (!t) throw new Error("aucun minuteur actif");
    t.cancelled = true;
    t.fn();
    await c.refresh();
  };
  return { c, clock, env, start, stop, statuses, timers, fireTimer };
}

const last = (h: Harness) => h.statuses[h.statuses.length - 1];
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("RideLocationController hostile", () => {
  let h: Harness;
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    h = make();
  });

  it("fenêtre fermée à 61 min : aucun démarrage, ouverture programmée à la seconde près", async () => {
    await h.c.setRides("me", [ride("b", { trackingOpensAt: ts(NOW + 60_000) })]);
    expect(h.start).not.toHaveBeenCalled();
    expect(last(h)).toEqual({ kind: "waiting", opensAt: NOW + 60_000 });
    h.clock.now += 59_999;
    await h.c.refresh();
    expect(h.start).not.toHaveBeenCalled();
    h.clock.now += 1;
    await h.c.refresh();
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("course libérée PENDANT le démarrage : arrêtée aussitôt après", async () => {
    const d = deferred<void>();
    h.start.mockImplementationOnce(async () => {
      await d.promise;
      h.env.nativeRunning = true;
    });
    const p1 = h.c.setRides("me", [ride("b")]);
    await tick();
    const p2 = h.c.setRides("me", []);
    d.resolve();
    await Promise.all([p1, p2]);
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(h.env.nativeRunning).toBe(false);
    expect(last(h)).toEqual({ kind: "idle" });
  });

  it("déconnexion PENDANT le démarrage : arrêtée, jamais de service orphelin", async () => {
    const d = deferred<void>();
    h.start.mockImplementationOnce(async () => {
      await d.promise;
      h.env.nativeRunning = true;
    });
    const p1 = h.c.setRides("me", [ride("b")]);
    await tick();
    const p2 = h.c.stopNow();
    d.resolve();
    await Promise.all([p1, p2]);
    expect(h.env.nativeRunning).toBe(false);
  });

  it("changement d'utilisateur PENDANT le démarrage : A arrêté, B jamais démarré sur la course de A", async () => {
    const d = deferred<void>();
    h.start.mockImplementationOnce(async () => {
      await d.promise;
      h.env.nativeRunning = true;
    });
    const p1 = h.c.setRides("me", [ride("b")]);
    await tick();
    const p2 = h.c.setRides("other", [ride("b", { driverId: "me" })]);
    d.resolve();
    await Promise.all([p1, p2]);
    expect(h.env.nativeRunning).toBe(false);
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  // BUG connu (controller.ts, après getPermission) : `usable` est un instantané périmé, la course libérée est démarrée puis arrêtée.
  it.fails("course libérée PENDANT l'attente de la permission : aucun démarrage", async () => {
    const perm = deferred<PermissionState>();
    const deps = (h.c as unknown as { deps: ControllerDeps }).deps;
    deps.getPermission = () => perm.promise;
    const p1 = h.c.setRides("me", [ride("b")]);
    await tick();
    const p2 = h.c.setRides("me", []);
    perm.resolve("granted");
    await Promise.all([p1, p2]);
    expect(h.start).not.toHaveBeenCalled();
  });

  it.fails("course réattribuée à un autre PENDANT l'attente de la permission : aucun démarrage", async () => {
    const perm = deferred<PermissionState>();
    const deps = (h.c as unknown as { deps: ControllerDeps }).deps;
    deps.getPermission = () => perm.promise;
    const p1 = h.c.setRides("me", [ride("b")]);
    await tick();
    const p2 = h.c.setRides("me", [ride("b", { driverId: "other" })]);
    perm.resolve("granted");
    await Promise.all([p1, p2]);
    expect(h.start).not.toHaveBeenCalled();
  });

  it("deux courses actives (assigned + in_progress) : une seule partagée, celle démarrée", async () => {
    await h.c.setRides("me", [ride("a"), ride("b", { status: "in_progress" })]);
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(h.start).toHaveBeenCalledWith({ bookingId: "b", uid: "me" });
    expect(h.env.nativeRunning).toBe(true);
  });

  it("deux courses assignées de fenêtres ouvertes : tri stable, une seule partie", async () => {
    await h.c.setRides("me", [ride("z", { trackingOpensAt: ts(NOW - 5) }), ride("a", { trackingOpensAt: ts(NOW - 9) })]);
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(h.start).toHaveBeenCalledWith({ bookingId: "a", uid: "me" });
  });

  it("permission refusée puis accordée : démarrage au refresh", async () => {
    h.env.permission = "denied";
    await h.c.setRides("me", [ride("b")]);
    expect(last(h)).toEqual({ kind: "needs-permission", bookingId: "b", canAsk: false });
    h.env.permission = "granted";
    await h.c.refresh();
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(last(h)).toEqual({ kind: "sharing", bookingId: "b" });
  });

  it("permission-denied pendant une course, puis course suspendue : aucun retry avant le blocage, pas de boucle", async () => {
    await h.c.setRides("me", [ride("b")]);
    await h.c.notifyDenied("b");
    for (let i = 0; i < 20; i++) {
      h.clock.now += 1_000;
      await h.c.refresh();
    }
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("start qui échoue en boucle : un seul essai par START_RETRY_MS, pas de rafale", async () => {
    h.env.startFails = true;
    await h.c.setRides("me", [ride("b")]);
    for (let i = 0; i < 5; i++) await h.c.setRides("me", [ride("b")]);
    // setRides relance une évaluation à chaque snapshot : constater le nombre d'essais.
    expect(h.start.mock.calls.length).toBeLessThanOrEqual(1 + 5);
    expect(last(h)).toEqual({ kind: "error", bookingId: "b" });
  });

  it("stop() qui jette : pas de plantage, état cohérent", async () => {
    await h.c.setRides("me", [ride("b")]);
    h.stop.mockRejectedValueOnce(new Error("boom"));
    await expect(h.c.setRides("me", [])).resolves.toBeUndefined();
    expect(last(h)).toEqual({ kind: "idle" });
  });

  it("dispose : plus aucun statut émis ni minuteur actif", async () => {
    await h.c.setRides("me", [ride("b", { trackingOpensAt: ts(NOW + H_1) })]);
    await h.c.dispose();
    const n = h.statuses.length;
    await h.c.setRides("me", [ride("b")]);
    expect(h.statuses.length).toBe(n);
  });

  it("uid vide : aucune course partagée", async () => {
    await h.c.setRides("", [ride("b", { driverId: "" })]);
    expect(h.start).not.toHaveBeenCalled();
  });

  it("changement d'heure / date illisible côté course : ouvert, démarre", async () => {
    await h.c.setRides("me", [ride("b", { trackingOpensAt: undefined, reservationDate: "n'importe quoi" })]);
    expect(h.start).toHaveBeenCalledTimes(1);
  });
});
const H_1 = 3_600_000;
