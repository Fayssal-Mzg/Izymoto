// QA M3f : le module de rappels locaux (src/reminders.ts) avec expo-notifications simulé par un magasin
// en mémoire. Scénarios : bascule du compte A au compte B sur le même téléphone, déconnexion en cours de
// synchronisation, permission refusée, notifications étrangères intactes.
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  scheduled: new Map<string, { identifier: string; content: any; trigger: any }>(),
  permission: "granted" as string,
  gate: null as null | Promise<void>,
}));

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "android" } }));
vi.mock("react", () => ({ useEffect: () => undefined, useRef: (v: unknown) => ({ current: v }) }));
vi.mock("expo-notifications", () => ({
  SchedulableTriggerInputTypes: { DATE: "date" },
  getPermissionsAsync: async () => {
    if (store.gate) await store.gate;
    return { status: store.permission };
  },
  getAllScheduledNotificationsAsync: async () => [...store.scheduled.values()].map((n) => ({ ...n, trigger: { type: "date", value: n.trigger.date } })),
  scheduleNotificationAsync: async (r: any) => {
    store.scheduled.set(r.identifier, r);
    return r.identifier;
  },
  cancelScheduledNotificationAsync: async (id: string) => {
    store.scheduled.delete(id);
  },
}));
vi.mock("@izymoto/shared", async () => {
  // Seules les fonctions pures sont réelles ; le reste (Firebase, natif) est simulé.
  const pure = await import("../../../packages/shared/src/reminders");
  const links = await import("../../../packages/shared/src/deepLinks");
  return {
    ...pure,
    isValidBookingId: links.isValidBookingId,
    subscribeTrackedBookings: () => () => undefined,
    getPushPermission: async () => {
      if (store.gate) await store.gate;
      return store.permission === "granted" ? "granted" : "denied";
    },
  };
});

import { cancelAllReminders, syncReminders } from "../src/reminders";

const MIN = 60_000;
const inMin = (m: number) => new Date(Date.now() + m * MIN);
const ride = (id: string, driverId: string, m = 180, status = "assigned") => ({ id, status, driverId, reservationDate: inMin(m) });
const ids = () => [...store.scheduled.keys()].sort();

beforeEach(async () => {
  store.scheduled.clear();
  store.permission = "granted";
  store.gate = null;
  await cancelAllReminders();
});

describe("rappels : bascule de compte sur le même téléphone", () => {
  it("A programmé, déconnexion (cancelAll), B se connecte : aucun rappel de A, ceux de B seulement", async () => {
    await syncReminders([ride("rideA1", "A"), ride("rideA2", "A", 240)], "A");
    expect(ids()).toEqual(["ride_reminder:rideA1", "ride_reminder:rideA2"]);
    await cancelAllReminders();
    expect(ids()).toEqual([]);
    await syncReminders([ride("rideB1", "B", 200)], "B");
    expect(ids()).toEqual(["ride_reminder:rideB1"]);
  });

  it("bascule sans passer par la déconnexion : la synchronisation de B retire les rappels de A", async () => {
    await syncReminders([ride("rideA1", "A")], "A");
    await syncReminders([ride("rideA1", "A"), ride("rideB1", "B")], "B");
    expect(ids()).toEqual(["ride_reminder:rideB1"]);
  });

  it("synchronisation de A en attente pendant la déconnexion : rien n'est programmé après l'annulation", async () => {
    let release!: () => void;
    store.gate = new Promise<void>((r) => (release = r));
    const pending = syncReminders([ride("rideA1", "A")], "A");
    const cancel = cancelAllReminders();
    release();
    await Promise.all([pending, cancel]);
    expect(ids()).toEqual([]);
    store.gate = null;
    await syncReminders([ride("rideB1", "B")], "B");
    expect(ids()).toEqual(["ride_reminder:rideB1"]);
  });

  it("permission retirée : tous les rappels sont annulés, rien n'est programmé", async () => {
    await syncReminders([ride("rideA1", "A")], "A");
    store.permission = "denied";
    await syncReminders([ride("rideA1", "A")], "A");
    expect(ids()).toEqual([]);
  });

  it("une notification programmée étrangère (autre préfixe) n'est jamais annulée", async () => {
    store.scheduled.set("autre:1", { identifier: "autre:1", content: {}, trigger: { date: Date.now() + 1e7 } });
    await syncReminders([ride("rideA1", "A")], "A");
    await cancelAllReminders();
    expect(ids()).toEqual(["autre:1"]);
  });

  it("contenu programmé : libellés fixes, data = type + bookingId, canal default", async () => {
    await syncReminders([{ ...ride("rideA1", "A"), name: "Jean Dupont", phone: "0612345678" } as any], "A");
    const r = store.scheduled.get("ride_reminder:rideA1")!;
    expect(Object.keys(r.content.data).sort()).toEqual(["bookingId", "type"]);
    expect(r.content.title).toBe("Course dans 60 min");
    expect(JSON.stringify(r.content)).not.toMatch(/Jean|Dupont|0612345678/);
    expect(r.trigger.channelId).toBe("default");
  });

  it("course annulée ou terminée entre deux synchronisations : son rappel disparaît", async () => {
    await syncReminders([ride("rideA1", "A"), ride("rideA2", "A", 240)], "A");
    await syncReminders([ride("rideA1", "A", 180, "cancelled"), ride("rideA2", "A", 240)], "A");
    expect(ids()).toEqual(["ride_reminder:rideA2"]);
  });
});
