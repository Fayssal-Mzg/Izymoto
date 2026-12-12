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

describe("RideLocationController", () => {
  let h: Harness;
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    h = make();
  });

  it("démarre à l'acceptation (course assignée, fenêtre ouverte, permission accordée, premier plan)", async () => {
    await h.c.setRides("me", [ride("b1")]);
    expect(h.start).toHaveBeenCalledWith({ bookingId: "b1", uid: "me" });
    expect(last(h)).toEqual({ kind: "sharing", bookingId: "b1" });
  });

  it("ne démarre pas deux fois pour la même course (reprise au premier plan comprise)", async () => {
    await h.c.setRides("me", [ride("b1")]);
    await h.c.refresh();
    await h.c.setRides("me", [ride("b1", { status: "in_progress" })]);
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(h.stop).not.toHaveBeenCalled();
  });

  it("course réservée à l'avance : programmation, puis démarrage à l'ouverture de la fenêtre", async () => {
    const opens = NOW + 90 * 60_000;
    await h.c.setRides("me", [ride("b1", { trackingOpensAt: ts(opens) })]);
    expect(h.start).not.toHaveBeenCalled();
    expect(last(h)).toEqual({ kind: "waiting", opensAt: opens });
    expect(h.timers.at(-1)?.ms).toBe(90 * 60_000);
    h.clock.now = opens;
    await h.fireTimer();
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(last(h)).toEqual({ kind: "sharing", bookingId: "b1" });
  });

  it("fenêtre fermée : la re-vérification au premier plan ne démarre rien avant l'heure", async () => {
    await h.c.setRides("me", [ride("b1", { trackingOpensAt: ts(NOW + 60_000) })]);
    h.clock.now = NOW + 59_000;
    await h.c.refresh();
    expect(h.start).not.toHaveBeenCalled();
    h.clock.now = NOW + 60_000;
    await h.c.refresh();
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("minuteur long plafonné à 6 h puis réévalué", async () => {
    await h.c.setRides("me", [ride("b1", { trackingOpensAt: ts(NOW + 48 * 3_600_000) })]);
    expect(h.timers.at(-1)?.ms).toBe(6 * 3_600_000);
  });

  it("arrêt quand la course disparaît (terminée, libérée, annulée, statut changé)", async () => {
    await h.c.setRides("me", [ride("b1")]);
    await h.c.setRides("me", []);
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(last(h)).toEqual({ kind: "idle" });
    await h.c.setRides("me", [ride("b1", { status: "completed_by_driver" })]);
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("arrêt si la course passe à un autre chauffeur", async () => {
    await h.c.setRides("me", [ride("b1")]);
    await h.c.setRides("me", [ride("b1", { driverId: "autre" })]);
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(last(h)).toEqual({ kind: "idle" });
  });

  it("arrêt immédiat : fiche non active, déconnexion, suppression du compte", async () => {
    await h.c.setRides("me", [ride("b1")]);
    await h.c.stopNow();
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(last(h)).toEqual({ kind: "idle" });
    await h.c.refresh();
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("changement de compte : jamais de partage au nom de l'autre", async () => {
    await h.c.setRides("me", [ride("b1")]);
    await h.c.setRides("autre", [ride("b1")]);
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("une seule course partagée : la démarrée prime, puis bascule à la fin", async () => {
    await h.c.setRides("me", [ride("a")]);
    expect(h.start).toHaveBeenLastCalledWith({ bookingId: "a", uid: "me" });
    await h.c.setRides("me", [ride("a"), ride("b", { status: "in_progress", trackingOpensAt: undefined })]);
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(h.start).toHaveBeenLastCalledWith({ bookingId: "b", uid: "me" });
    await h.c.setRides("me", [ride("a")]);
    expect(h.start).toHaveBeenLastCalledWith({ bookingId: "a", uid: "me" });
  });

  it("permission refusée : course possible, aucun démarrage, bandeau (canAsk selon l'état)", async () => {
    h.env.permission = "undetermined";
    await h.c.setRides("me", [ride("b1")]);
    expect(h.start).not.toHaveBeenCalled();
    expect(last(h)).toEqual({ kind: "needs-permission", bookingId: "b1", canAsk: true });
    h.env.permission = "denied";
    await h.c.refresh();
    expect(last(h)).toEqual({ kind: "needs-permission", bookingId: "b1", canAsk: false });
    // permission accordée dans les réglages, retour au premier plan : reprise
    h.env.permission = "granted";
    await h.c.refresh();
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(last(h)).toEqual({ kind: "sharing", bookingId: "b1" });
  });

  it("arrière-plan : aucun démarrage (service de premier plan Android), reprise au retour au premier plan", async () => {
    h.env.foreground = false;
    await h.c.setRides("me", [ride("b1")]);
    expect(h.start).not.toHaveBeenCalled();
    expect(last(h)).toEqual({ kind: "needs-foreground", bookingId: "b1" });
    h.env.foreground = true;
    await h.c.refresh();
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it("partage en cours et appli en arrière-plan : rien n'est touché", async () => {
    await h.c.setRides("me", [ride("b1")]);
    h.env.foreground = false;
    await h.c.setRides("me", [ride("b1", { status: "in_progress" })]);
    expect(h.stop).not.toHaveBeenCalled();
    expect(last(h)).toEqual({ kind: "sharing", bookingId: "b1" });
  });

  it("permission retirée pendant le partage : arrêt, puis bandeau", async () => {
    await h.c.setRides("me", [ride("b1")]);
    h.env.permission = "denied";
    await h.c.refresh();
    expect(h.stop).toHaveBeenCalledTimes(1);
    expect(last(h)).toEqual({ kind: "needs-permission", bookingId: "b1", canAsk: false });
  });

  it("service natif arrêté par le système : redémarrage au premier plan", async () => {
    await h.c.setRides("me", [ride("b1")]);
    h.env.nativeRunning = false;
    await h.c.refresh();
    expect(h.start).toHaveBeenCalledTimes(2);
  });

  it("échec de démarrage : état d'erreur et nouvel essai programmé", async () => {
    h.env.startFails = true;
    await h.c.setRides("me", [ride("b1")]);
    expect(last(h)).toEqual({ kind: "error", bookingId: "b1" });
    expect(h.timers.at(-1)?.ms).toBe(START_RETRY_MS);
    h.env.startFails = false;
    await h.fireTimer();
    expect(last(h)).toEqual({ kind: "sharing", bookingId: "b1" });
  });

  it("écriture refusée par les règles : arrêt, pas de redémarrage avant DENIED_BLOCK_MS", async () => {
    await h.c.setRides("me", [ride("b1")]);
    await h.c.notifyDenied("b1");
    expect(h.stop).not.toHaveBeenCalled(); // la tâche s'est déjà arrêtée seule
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(last(h)).toEqual({ kind: "idle" });
    await h.c.refresh();
    await h.c.setRides("me", [ride("b1")]);
    expect(h.start).toHaveBeenCalledTimes(1);
    h.clock.now += DENIED_BLOCK_MS;
    await h.c.refresh();
    expect(h.start).toHaveBeenCalledTimes(2);
  });

  it("une autre course n'est pas bloquée par le refus de la première", async () => {
    await h.c.setRides("me", [ride("a")]);
    await h.c.notifyDenied("a");
    await h.c.setRides("me", [ride("a"), ride("b", { trackingOpensAt: ts(NOW - 500) })]);
    expect(h.start).toHaveBeenCalledTimes(2);
    expect(h.start).toHaveBeenLastCalledWith({ bookingId: "b", uid: "me" });
  });

  it("notifyStopped (permission retirée côté tâche) : réévaluation", async () => {
    await h.c.setRides("me", [ride("b1")]);
    h.env.nativeRunning = false;
    h.env.permission = "denied";
    await h.c.notifyStopped("b1");
    expect(last(h)).toEqual({ kind: "needs-permission", bookingId: "b1", canAsk: false });
  });

  it("isTracked : seulement mes courses assignées / en cours", async () => {
    await h.c.setRides("me", [ride("a"), ride("b", { status: "in_progress" }), ride("c", { driverId: "autre" })]);
    expect(h.c.isTracked("a")).toBe(true);
    expect(h.c.isTracked("b")).toBe(true);
    expect(h.c.isTracked("c")).toBe(false);
    expect(h.c.isTracked("zz")).toBe(false);
    await h.c.setRides("me", []);
    expect(h.c.isTracked("a")).toBe(false);
  });

  it("l'état n'est émis qu'en cas de changement", async () => {
    await h.c.setRides("me", [ride("b1")]);
    const n = h.statuses.length;
    await h.c.refresh();
    await h.c.refresh();
    expect(h.statuses.length).toBe(n);
  });

  it("jamais de démarrage simultané : les évaluations sont sérialisées", async () => {
    await Promise.all([h.c.setRides("me", [ride("b1")]), h.c.refresh(), h.c.refresh(), h.c.setRides("me", [ride("b1")])]);
    expect(h.start).toHaveBeenCalledTimes(1);
  });
});
