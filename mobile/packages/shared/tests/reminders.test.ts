import { describe, expect, it } from "vitest";
import {
  REMINDER_MAX,
  allReminderIdentifiers,
  diffReminders,
  planReminders,
  notificationHandledKey,
  remindersAfterListenError,
  reminderContent,
  scheduledFireAt,
  type PlannedReminder,
  type ReminderSource,
} from "../src/reminders";
import { pathFromNotificationData } from "../src/deepLinks";

const UID = "driver1";
const NOW = Date.UTC(2026, 10, 12, 10, 0, 0); // 12/11/2026 11:00 à Paris (hiver)
const MIN = 60_000;
const ride = (id: string, departure: unknown, over: Partial<ReminderSource> = {}): ReminderSource => ({
  id,
  status: "assigned",
  driverId: UID,
  reservationDate: departure,
  ...over,
});
const at = (offsetMin: number) => new Date(NOW + offsetMin * MIN);

describe("planReminders", () => {
  it("rappel à H-60 pour une course assignée", () => {
    const [p] = planReminders([ride("a1", at(120))], UID, NOW);
    expect(p).toMatchObject({ identifier: "ride_reminder:a1", bookingId: "a1", fireAt: NOW + 60 * MIN });
  });
  it("moins de 61 minutes avant le départ : aucun rappel ; à 62 min : un rappel", () => {
    expect(planReminders([ride("a", at(60)), ride("b", at(30)), ride("c", at(61))], UID, NOW)).toEqual([]);
    expect(planReminders([ride("c", at(62))], UID, NOW)).toHaveLength(1);
  });
  it("course en cours, autre chauffeur, statut inconnu : aucun rappel", () => {
    const rides = [ride("a", at(300), { status: "in_progress" }), ride("b", at(300), { driverId: "other" }), ride("c", at(300), { status: "cancelled" })];
    expect(planReminders(rides, UID, NOW)).toEqual([]);
    expect(planReminders([ride("a", at(300))], "", NOW)).toEqual([]);
  });
  it("dates illisibles : ignorées ; chaîne ISO lue (heure de Paris sans fuseau)", () => {
    expect(planReminders([ride("a", "demain"), ride("b", null), ride("c", undefined), ride("d", {}), ride("e", "2026-13-45T10:00")], UID, NOW)).toEqual([]);
    const [p] = planReminders([ride("a", "2026-11-12T14:30:00")], UID, NOW);
    expect(p?.fireAt).toBe(Date.UTC(2026, 10, 12, 13, 30) - 60 * MIN);
  });
  it("timestamp Firestore { seconds } lu", () => {
    const [p] = planReminders([ride("a", { seconds: (NOW + 180 * MIN) / 1000 })], UID, NOW);
    expect(p?.fireAt).toBe(NOW + 120 * MIN);
  });
  it("ids invalides ou doublons ignorés", () => {
    expect(planReminders([ride("../x", at(300)), ride("a b", at(300)), ride("", at(300))], UID, NOW)).toEqual([]);
    expect(planReminders([ride("a", at(300)), ride("a", at(400))], UID, NOW)).toHaveLength(1);
  });
  it("borne de 20, les plus proches d'abord", () => {
    const rides = Array.from({ length: 30 }, (_, i) => ride(`r${i}`, at(1000 - i * 10)));
    const planned = planReminders(rides, UID, NOW);
    expect(planned).toHaveLength(REMINDER_MAX);
    expect(planned[0]?.bookingId).toBe("r29");
    expect(planned.map((p) => p.fireAt)).toEqual([...planned.map((p) => p.fireAt)].sort((a, b) => a - b));
  });
});

describe("reminderContent", () => {
  it("libellés fixes, heure de Paris (hiver et été), data = type + bookingId", () => {
    expect(reminderContent({ bookingId: "a1", reservationDate: new Date(Date.UTC(2026, 10, 12, 13, 30)) })).toEqual({
      title: "Course dans 60 min",
      body: "Départ prévu à 14 h 30. Ouvrez Izymoto Chauffeur pour l'itinéraire.",
      data: { type: "ride_reminder", bookingId: "a1" },
    });
    expect(reminderContent({ bookingId: "a1", reservationDate: new Date(Date.UTC(2026, 6, 1, 12, 5)) })?.body).toContain("14 h 05");
    // Minuit à Paris
    expect(reminderContent({ bookingId: "a1", reservationDate: new Date(Date.UTC(2026, 10, 12, 23, 0)) })?.body).toContain("0 h 00");
  });
  it("passage à l'heure d'hiver du 25/10/2026", () => {
    // 02:30 UTC le 25/10 = 03:30 CET ; 00:30 UTC = 02:30 CEST
    expect(reminderContent({ bookingId: "a", reservationDate: new Date(Date.UTC(2026, 9, 25, 2, 30)) })?.body).toContain("3 h 30");
    expect(reminderContent({ bookingId: "a", reservationDate: new Date(Date.UTC(2026, 9, 25, 0, 30)) })?.body).toContain("2 h 30");
  });
  it("aucune donnée passager dans titre, corps ni data (valeurs témoins)", () => {
    const witness = {
      bookingId: "a1",
      reservationDate: new Date(Date.UTC(2026, 10, 12, 13, 30)),
      name: "Jeanne Passagère",
      phone: "+33699887766",
      email: "jeanne@example.com",
      depart: "12 rue des Témoins, Paris",
      arrivee: "Aéroport CDG Terminal 2E",
      notes: "Sonner deux fois",
      prix: 123.45,
      driverShareCents: 9876,
    };
    const content = reminderContent(witness);
    const json = JSON.stringify(content);
    for (const leak of ["Jeanne", "Passag", "33699887766", "example.com", "Témoins", "CDG", "Sonner", "123", "9876"]) expect(json).not.toContain(leak);
    expect(Object.keys(content?.data ?? {}).sort()).toEqual(["bookingId", "type"]);
  });
  it("id ou date invalides : null", () => {
    expect(reminderContent({ bookingId: "../x", reservationDate: new Date() })).toBeNull();
    expect(reminderContent({ bookingId: "a", reservationDate: "n'importe quoi" })).toBeNull();
    expect(reminderContent({ bookingId: 12, reservationDate: new Date() })).toBeNull();
  });
});

describe("diffReminders", () => {
  const plan = (id: string, fireAt = NOW + 10 * MIN): PlannedReminder => ({ identifier: `ride_reminder:${id}`, bookingId: id, fireAt, reservationDate: new Date(fireAt + 60 * MIN) });
  it("ne touche que le préfixe ride_reminder:", () => {
    const scheduled = [
      { identifier: "ride_reminder:old", fireAt: null },
      { identifier: "autre_rappel:x", fireAt: null },
      { identifier: "ride_reminder", fireAt: null },
      { identifier: "RIDE_REMINDER:y", fireAt: null },
      { identifier: "", fireAt: null },
    ];
    expect(diffReminders([], scheduled)).toEqual({ cancel: ["ride_reminder:old"], schedule: [] });
    expect(allReminderIdentifiers(scheduled)).toEqual(["ride_reminder:old"]);
  });
  it("idempotent : un plan déjà appliqué ne produit rien", () => {
    const p = [plan("a"), plan("b")];
    expect(diffReminders(p, [{ identifier: "ride_reminder:a", fireAt: p[0]!.fireAt }, { identifier: "ride_reminder:b", fireAt: null }])).toEqual({ cancel: [], schedule: [] });
  });
  it("ajoute le manquant, retire l'obsolète, reprogramme un décalage", () => {
    const p = [plan("a"), plan("b", NOW + 20 * MIN)];
    const r = diffReminders(p, [
      { identifier: "ride_reminder:b", fireAt: NOW + 5 * MIN },
      { identifier: "ride_reminder:gone", fireAt: null },
    ]);
    expect(r.cancel).toEqual(["ride_reminder:gone"]);
    expect(r.schedule.map((s) => s.bookingId).sort()).toEqual(["a", "b"]);
  });
  it("scheduledFireAt : nombre, Date, chaîne ; sinon null", () => {
    expect(scheduledFireAt({ type: "date", value: NOW })).toBe(NOW);
    expect(scheduledFireAt({ date: new Date(NOW) })).toBe(NOW);
    expect(scheduledFireAt({ value: new Date(NOW).toISOString() })).toBe(NOW);
    for (const t of [null, undefined, "x", {}, { value: 5 }, { value: "nope" }]) expect(scheduledFireAt(t)).toBeNull();
  });
});

describe("routage des notifications M3f", () => {
  it("ride_cancelled -> Mes courses, ride_reminder -> la course, sinon accueil", () => {
    expect(pathFromNotificationData({ type: "ride_cancelled", bookingId: "Ab_-1" })).toBe("/mes-courses");
    expect(pathFromNotificationData({ type: "ride_reminder", bookingId: "Ab_-1" })).toBe("/course/Ab_-1");
    expect(pathFromNotificationData({ type: "ride_available", bookingId: "Ab_-1" })).toBe("/course/Ab_-1");
  });
  it("ids hostiles, id absent, type inconnu, push_verify -> accueil", () => {
    for (const type of ["ride_cancelled", "ride_reminder"]) {
      for (const bookingId of ["../admin", "a/b", "a?x=1", "", "x".repeat(201), "http://evil.com", 12, null, undefined, {}, ["a"]]) {
        expect(pathFromNotificationData({ type, bookingId }), `${type} ${String(bookingId)}`).toBe("/");
      }
    }
    for (const type of ["push_verify", "ride_cancelled ", "RIDE_REMINDER", "ride_assigned", undefined, 5]) {
      expect(pathFromNotificationData({ type, bookingId: "abc" })).toBe("/");
    }
  });
});

describe("erreur d'écoute et toucher répété", () => {
  const rides = [ride("a", at(300))];
  it("lecture refusée : liste vidée et resynchronisation (rappels retirés)", () => {
    expect(remindersAfterListenError(rides, { code: "permission-denied" })).toEqual({ rides: [], resync: true });
  });
  it("coupure réseau ou erreur inconnue : liste conservée, aucune resynchronisation", () => {
    for (const e of [{ code: "unavailable" }, new Error("x"), null, undefined, "permission-denied"]) {
      expect(remindersAfterListenError(rides, e)).toEqual({ rides, resync: false });
    }
  });
  it("même identifiant de rappel reprogrammé : clé différente selon la date de remise", () => {
    expect(notificationHandledKey("ride_reminder:a", 1000)).not.toBe(notificationHandledKey("ride_reminder:a", 2000));
    expect(notificationHandledKey("ride_reminder:a", 1000)).toBe(notificationHandledKey("ride_reminder:a", 1000));
    expect(notificationHandledKey("x", undefined)).toBe("x@");
  });
});
