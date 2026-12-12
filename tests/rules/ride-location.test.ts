// Lot M3b : règles de `rideLocations/{bookingId}` (position du chauffeur pendant la course).
// Chaque refus a son témoin « autorisé » : le refus vient bien de la règle visée.
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { assertFails, assertSucceeds, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { actors, BOOKING, createEnv, seed, ts, UID } from "./helpers";

let env: RulesTestEnvironment;
let as: ReturnType<typeof actors>;

beforeAll(async () => {
  env = await createEnv();
  as = actors(env);
});
afterAll(async () => {
  await env.cleanup();
});

const now = new Date("2026-10-04T10:00:00Z");

beforeEach(async () => {
  await env.clearFirestore();
  await seed(env);
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const ride = (extra: object) => ({
      depart: "Paris", arrivee: "Orly", prix: 80, name: "Passager", phone: "+33600000001",
      createdAt: now, reservationDate: now, userId: UID.client, driverId: UID.driver, ...extra,
    });
    await db.collection("bookings").doc("bkDone").set(ride({ status: "completed_by_driver" }));
    await db.collection("bookings").doc("bkCancelled").set(ride({ status: "cancelled" }));
    await db.collection("bookings").doc("bkAwaiting").set(ride({ status: "awaiting_driver", driverId: null }));
  });
});

const fix = (over: Record<string, unknown> = {}) => ({
  driverId: UID.driver, lat: 48.85661, lng: 2.35222, heading: 90, speed: 12.5, accuracy: 8, ts: ts(), ...over,
});

const locRef = (ctx: any, id: string) => ctx.firestore().collection("rideLocations").doc(id);

// Document déjà présent (écrit par le chauffeur il y a `ageMs`).
async function seedLocation(id: string, ageMs: number, driverId: string = UID.driver) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("rideLocations").doc(id).set({
      driverId, lat: 48.8, lng: 2.3, heading: 10, speed: 5, accuracy: 10, ts: new Date(Date.now() - ageMs),
    });
  });
}

describe("rideLocations — écriture par le chauffeur assigné", () => {
  it("acceptée : chauffeur assigné, course assigned", async () => {
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).set(fix()));
  });
  it("acceptée : chauffeur assigné, course in_progress", async () => {
    await assertSucceeds(locRef(as.driver(), BOOKING.inProgress).set(fix()));
  });
  it("acceptée : champs optionnels absents ou null (cap invalide)", async () => {
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).set({ driverId: UID.driver, lat: 48.8, lng: 2.3, ts: ts() }));
    await assertSucceeds(locRef(as.driver(), BOOKING.inProgress).set(fix({ heading: null, speed: null, accuracy: null })));
  });

  it("refusée : autre chauffeur validé (course d'un autre)", async () => {
    await assertFails(locRef(as.driver2(), BOOKING.assigned).set(fix({ driverId: UID.driver2 })));
  });
  it("refusée : chauffeur en attente de validation (pending)", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("bookings").doc("bkPendingDrv").set({ userId: UID.client, status: "assigned", driverId: UID.driverPending });
    });
    await assertFails(locRef(as.driverPending(), "bkPendingDrv").set(fix({ driverId: UID.driverPending })));
  });
  it("refusée : chauffeur suspendu en cours de course (témoin : accepté avant)", async () => {
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).set(fix()));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("drivers").doc(UID.driver).update({ status: "suspended" });
    });
    await assertFails(locRef(as.driver(), BOOKING.inProgress).set(fix()));
  });
  it("refusée : le client de la course, anonyme", async () => {
    await assertFails(locRef(as.client(), BOOKING.assigned).set(fix({ driverId: UID.client })));
    await assertFails(locRef(as.client(), BOOKING.assigned).set(fix()));
    await assertFails(locRef(as.anonymous(), BOOKING.assigned).set(fix()));
  });
  it("refusée : l'admin n'écrit pas la position", async () => {
    await assertFails(locRef(as.admin(), BOOKING.assigned).set(fix({ driverId: UID.admin })));
  });

  it.each([
    ["awaiting_driver", "bkAwaiting"],
    ["completed_by_driver", "bkDone"],
    ["cancelled", "bkCancelled"],
    ["pending", BOOKING.clientOwn],
    ["inexistante", "bkNone"],
  ])("refusée : course %s", async (_label, id) => {
    await assertFails(locRef(as.driver(), id).set(fix()));
  });

  it("refusée : driverId usurpé", async () => {
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix({ driverId: UID.driver2 })));
  });
  it("refusée : champ en trop ou manquant", async () => {
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix({ extra: 1 })));
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix({ phone: "+33600000001" })));
    const { lat, ...sansLat } = fix();
    void lat;
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(sansLat));
  });
  it.each([
    ["lat > 90", { lat: 90.1 }],
    ["lat < -90", { lat: -90.1 }],
    ["lng > 180", { lng: 180.5 }],
    ["lng < -180", { lng: -181 }],
    ["lat texte", { lat: "48.8" }],
    ["lng null", { lng: null }],
    ["heading 360", { heading: 360 }],
    ["heading négatif", { heading: -1 }],
    ["heading texte", { heading: "90" }],
    ["speed 71", { speed: 71 }],
    ["speed négative", { speed: -0.5 }],
    ["accuracy 5001", { accuracy: 5001 }],
    ["accuracy négative", { accuracy: -1 }],
  ])("refusée : %s", async (_label, over) => {
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix(over)));
  });
  it("refusée : ts choisi par le client", async () => {
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix({ ts: new Date(Date.now() - 60_000) })));
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix({ ts: new Date("2030-01-01T00:00:00Z") })));
  });
  it("refusée : ts absent", async () => {
    const { ts: _t, ...sansTs } = fix();
    void _t;
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(sansTs));
  });

  it("cadence : refusée à moins de 2 s, acceptée à 5 s", async () => {
    await seedLocation(BOOKING.assigned, 500);
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix()));
    await seedLocation(BOOKING.inProgress, 5000);
    await assertSucceeds(locRef(as.driver(), BOOKING.inProgress).set(fix()));
  });
  it("cadence : la mise à jour (update) est soumise à la même règle", async () => {
    await seedLocation(BOOKING.assigned, 500);
    await assertFails(locRef(as.driver(), BOOKING.assigned).update({ lat: 48.9, ts: ts() }));
    await seedLocation(BOOKING.assigned, 6000);
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).update({ lat: 48.9, ts: ts() }));
  });
  it("refusée : écrire sur le document d'une autre course que la sienne", async () => {
    await assertFails(locRef(as.driver(), BOOKING.otherDriver).set(fix()));
  });
});

describe("rideLocations — lecture", () => {
  beforeEach(async () => {
    await seedLocation(BOOKING.assigned, 1000);
    await seedLocation(BOOKING.inProgress, 1000);
    await seedLocation(BOOKING.otherDriver, 1000, UID.driver2);
    await seedLocation("bkDone", 1000);
  });

  it("le client de la course lit pendant le suivi (assigned et in_progress)", async () => {
    await assertSucceeds(locRef(as.client(), BOOKING.assigned).get());
    await assertSucceeds(locRef(as.client(), BOOKING.inProgress).get());
  });
  it("le client ne lit plus une fois la course terminée (document pas encore purgé)", async () => {
    await assertFails(locRef(as.client(), "bkDone").get());
  });
  it("un autre client ne lit pas", async () => {
    await assertFails(locRef(as.client2(), BOOKING.assigned).get());
    await assertFails(locRef(as.client(), BOOKING.otherDriver).get());
  });
  it("le chauffeur ne relit pas sa propre position", async () => {
    await assertFails(locRef(as.driver(), BOOKING.assigned).get());
  });
  it("anonyme : refus", async () => {
    await assertFails(locRef(as.anonymous(), BOOKING.assigned).get());
  });
  it("l'admin lit", async () => {
    await assertSucceeds(locRef(as.admin(), BOOKING.assigned).get());
    await assertSucceeds(locRef(as.admin(), "bkDone").get());
  });
  it("aucune requête de liste, pour personne (admin et client compris)", async () => {
    await assertFails(as.client().firestore().collection("rideLocations").get());
    await assertFails(as.driver().firestore().collection("rideLocations").get());
    await assertFails(as.admin().firestore().collection("rideLocations").get());
    await assertFails(
      as.client().firestore().collection("rideLocations").where("driverId", "==", UID.driver).get()
    );
  });
});

describe("rideLocations — suppression", () => {
  beforeEach(async () => {
    await seedLocation(BOOKING.assigned, 1000);
  });
  it("le chauffeur du document ne peut PAS effacer (le serveur efface ; ferme delete + create)", async () => {
    await assertFails(locRef(as.driver(), BOOKING.assigned).delete());
  });
  it("l'admin peut effacer", async () => {
    await assertSucceeds(locRef(as.admin(), BOOKING.assigned).delete());
  });
  it("le client, un autre chauffeur et l'anonyme ne peuvent pas", async () => {
    await assertFails(locRef(as.client(), BOOKING.assigned).delete());
    await assertFails(locRef(as.driver2(), BOOKING.assigned).delete());
    await assertFails(locRef(as.anonymous(), BOOKING.assigned).delete());
  });
});

describe("rideLocations — chauffeur actuellement assigné (lecture)", () => {
  it("le client ne lit pas la position d'un ancien chauffeur resté dans le document", async () => {
    await seedLocation(BOOKING.assigned, 1000, UID.driver2); // course assignée à driverOk
    await assertFails(locRef(as.client(), BOOKING.assigned).get());
    await seedLocation(BOOKING.inProgress, 1000); // témoin : chauffeur actuel
    await assertSucceeds(locRef(as.client(), BOOKING.inProgress).get());
  });
});

// Fenêtre de partage : 60 min avant le départ, imposée quand reservationDate est un Timestamp.
describe("rideLocations — fenêtre de 60 minutes avant le départ", () => {
  const inMs = (ms: number) => new Date(Date.now() + ms);
  async function seedRide(id: string, reservationDate: unknown, status = "assigned") {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("bookings").doc(id).set({
        userId: UID.client, driverId: UID.driver, status, depart: "Paris", arrivee: "Orly", prix: 80, createdAt: now, reservationDate,
      });
    });
  }
  it("course dans 3 h : écriture refusée ; dans 30 min : acceptée", async () => {
    await seedRide("bkLate", inMs(3 * 3600_000));
    await seedRide("bkSoon", inMs(30 * 60_000));
    await assertFails(locRef(as.driver(), "bkLate").set(fix()));
    await assertSucceeds(locRef(as.driver(), "bkSoon").set(fix()));
  });
  it("course déjà démarrée (in_progress) : acceptée quelle que soit la date", async () => {
    await seedRide("bkRolling", inMs(5 * 24 * 3600_000), "in_progress");
    await assertSucceeds(locRef(as.driver(), "bkRolling").set(fix()));
  });
  it("lecture : refusée au client avant la fenêtre, acceptée dedans ; l'admin lit toujours", async () => {
    await seedRide("bkLate", inMs(3 * 3600_000));
    await seedRide("bkSoon", inMs(30 * 60_000));
    await seedLocation("bkLate", 1000);
    await seedLocation("bkSoon", 1000);
    await assertFails(locRef(as.client(), "bkLate").get());
    await assertSucceeds(locRef(as.client(), "bkSoon").get());
    await assertSucceeds(locRef(as.admin(), "bkLate").get());
  });
  it("course assignée avant `trackingOpensAt`, date en texte ISO : repli ouvert (comportement historique)", async () => {
    await seedRide("bkIso", new Date(Date.now() + 3 * 3600_000).toISOString());
    await assertSucceeds(locRef(as.driver(), "bkIso").set(fix()));
  });
});

// `trackingOpensAt` : posé par le serveur à l'acceptation, quel que soit le format de reservationDate.
describe("rideLocations — fenêtre via trackingOpensAt (date en texte ISO)", () => {
  const inMs = (ms: number) => new Date(Date.now() + ms);
  async function seedRide(id: string, opensAt: unknown, status = "assigned", reservationDate: unknown = inMs(5 * 3600_000).toISOString()) {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("bookings").doc(id).set({
        userId: UID.client, driverId: UID.driver, status, depart: "Paris", arrivee: "Orly", prix: 80, createdAt: now,
        reservationDate, ...(opensAt === undefined ? {} : { trackingOpensAt: opensAt }),
      });
    });
  }
  it("ISO dans 3 h (ouverture dans 2 h) : écriture et lecture refusées ; dans 30 min (ouverte) : acceptées", async () => {
    await seedRide("bkLate", inMs(2 * 3600_000));
    await seedRide("bkSoon", inMs(-30 * 60_000));
    await seedLocation("bkLate", 10_000);
    await seedLocation("bkSoon", 10_000);
    await assertFails(locRef(as.driver(), "bkLate").set(fix()));
    await assertFails(locRef(as.client(), "bkLate").get());
    await assertSucceeds(locRef(as.driver(), "bkSoon").set(fix()));
    await assertSucceeds(locRef(as.client(), "bkSoon").get());
    await assertSucceeds(locRef(as.admin(), "bkLate").get());
  });
  it("in_progress : toujours ouvert, même avec une ouverture dans le futur", async () => {
    await seedRide("bkRolling", inMs(48 * 3600_000), "in_progress");
    await assertSucceeds(locRef(as.driver(), "bkRolling").set(fix()));
  });
  it("trackingOpensAt prime sur reservationDate (Timestamp lointain mais ouverture passée -> ouvert)", async () => {
    await seedRide("bkPrime", inMs(-60_000), "assigned", inMs(5 * 3600_000));
    await assertSucceeds(locRef(as.driver(), "bkPrime").set(fix()));
  });
  it("trackingOpensAt absent et reservationDate absente ou nulle : ouvert", async () => {
    await seedRide("bkNoDate", undefined, "assigned", null);
    await assertSucceeds(locRef(as.driver(), "bkNoDate").set(fix()));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("bookings").doc("bkNoField").set({ userId: UID.client, driverId: UID.driver, status: "assigned", prix: 80, createdAt: now });
    });
    await assertSucceeds(locRef(as.driver(), "bkNoField").set(fix()));
  });
  it("trackingOpensAt d'un mauvais type (texte) : traité comme absent, repli ouvert, jamais d'erreur", async () => {
    await seedRide("bkBad", "demain", "assigned", null);
    await assertSucceeds(locRef(as.driver(), "bkBad").set(fix()));
  });
});
