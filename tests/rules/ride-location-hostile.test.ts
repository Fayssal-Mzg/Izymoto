// QA M3b : tests hostiles de `rideLocations/{bookingId}` (complète ride-location.test.ts).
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
beforeEach(async () => {
  await env.clearFirestore();
  await seed(env);
});

const fix = (over: Record<string, unknown> = {}) => ({
  driverId: UID.driver, lat: 48.85661, lng: 2.35222, heading: 90, speed: 12.5, accuracy: 8, ts: ts(), ...over,
});
const locRef = (ctx: any, id: string) => ctx.firestore().collection("rideLocations").doc(id);
const setBooking = (id: string, data: Record<string, unknown>, merge = false) =>
  env.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("bookings").doc(id).set(data, { merge });
  });
async function seedLocation(id: string, ageMs: number, driverId: string = UID.driver) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().collection("rideLocations").doc(id).set({
      driverId, lat: 48.8, lng: 2.3, heading: 10, speed: 5, accuracy: 10, ts: new Date(Date.now() - ageMs),
    });
  });
}

describe("réaffectation et fin de course", () => {
  it("chauffeur réassigné après une écriture : l'ancien ne peut plus créer ni mettre à jour ; le nouveau le peut", async () => {
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).set(fix()));
    await setBooking(BOOKING.assigned, { driverId: UID.driver2 }, true);
    await seedLocation(BOOKING.assigned, 10_000); // document déjà ancien (cadence passée)
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix()));
    await assertFails(locRef(as.driver(), BOOKING.assigned).update({ lat: 48.9, ts: ts() }));
    await assertSucceeds(locRef(as.driver2(), BOOKING.assigned).set(fix({ driverId: UID.driver2 })));
  });

  it("course passée à completed/completed_by_driver/cancelled après écriture : update et lecture refusés", async () => {
    for (const status of ["completed", "completed_by_driver", "cancelled"]) {
      await seedLocation(BOOKING.inProgress, 10_000);
      // témoin : avant la transition, update et lecture client acceptés
      await assertSucceeds(locRef(as.driver(), BOOKING.inProgress).update({ lat: 48.9, ts: ts() }));
      await assertSucceeds(locRef(as.client(), BOOKING.inProgress).get());
      await setBooking(BOOKING.inProgress, { status }, true);
      await seedLocation(BOOKING.inProgress, 10_000);
      await assertFails(locRef(as.driver(), BOOKING.inProgress).update({ lat: 48.9, ts: ts() }), );
      await assertFails(locRef(as.driver(), BOOKING.inProgress).set(fix()));
      await assertFails(locRef(as.client(), BOOKING.inProgress).get());
      await setBooking(BOOKING.inProgress, { status: "in_progress" }, true);
    }
  });

  it("course remise en awaiting_driver (libérée) : l'ancien chauffeur ne peut plus écrire", async () => {
    await seedLocation(BOOKING.assigned, 10_000);
    await setBooking(BOOKING.assigned, { status: "awaiting_driver", driverId: null }, true);
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix()));
    await assertFails(locRef(as.client(), BOOKING.assigned).get());
  });

  it("le client d'une course non suivie (pending, sans chauffeur) ne lit rien ; course d'un autre client avec bookingId deviné : refus", async () => {
    await seedLocation(BOOKING.clientOwn, 1000);
    await assertFails(locRef(as.client(), BOOKING.clientOwn).get());
    await seedLocation(BOOKING.otherDriver, 1000, UID.driver2);
    await assertFails(locRef(as.client(), BOOKING.otherDriver).get());
    await assertFails(locRef(as.driver(), BOOKING.otherDriver).get());
    await assertFails(locRef(as.driver2(), BOOKING.otherDriver).get());
  });

  it("course d'invité (sans userId) : aucun client ne lit", async () => {
    await setBooking("bkGuest", { status: "assigned", driverId: UID.driver, depart: "A", arrivee: "B" });
    await seedLocation("bkGuest", 1000);
    await assertFails(locRef(as.client(), "bkGuest").get());
    await assertFails(locRef(as.anonymous(), "bkGuest").get());
    await assertSucceeds(locRef(as.admin(), "bkGuest").get()); // témoin : le document existe bien
  });
});

describe("cadence : contournements", () => {
  it("témoin : écriture < 2 s refusée tant que le document existe", async () => {
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).set(fix()));
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix()));
  });
  // La cadence repose sur `resource == null || ...` : delete puis create immédiat contourne la limite
  // (le chauffeur peut effacer son document, § 3). it.fails : le test décrit le comportement ATTENDU
  // (critère « cadence imposée ») et échoue aujourd'hui -> bug signalé au rapport.
  it.fails("delete puis create immédiat : devrait être refusé (contournement de la cadence)", async () => {
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).set(fix()));
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).delete());
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix()));
  });
  it("update ne peut pas modifier driverId vers un autre uid ni ajouter un champ", async () => {
    await seedLocation(BOOKING.assigned, 10_000);
    await assertFails(locRef(as.driver(), BOOKING.assigned).update({ driverId: UID.driver2, ts: ts() }));
    await assertFails(locRef(as.driver(), BOOKING.assigned).update({ note: "x", ts: ts() }));
    await assertFails(locRef(as.driver(), BOOKING.assigned).update({ lat: 48.9 })); // ts non renouvelé
  });
});

describe("valeurs numériques hostiles", () => {
  it.each([
    ["lat NaN", { lat: NaN }],
    ["lng NaN", { lng: NaN }],
    ["lat +Infinity", { lat: Infinity }],
    ["lat -Infinity", { lat: -Infinity }],
    ["lng Infinity", { lng: Infinity }],
    ["heading NaN", { heading: NaN }],
    ["heading Infinity", { heading: Infinity }],
    ["speed NaN", { speed: NaN }],
    ["speed Infinity", { speed: Infinity }],
    ["accuracy NaN", { accuracy: NaN }],
    ["accuracy Infinity", { accuracy: Infinity }],
    ["lat null", { lat: null }],
    ["lng chaîne numérique", { lng: "2.35" }],
    ["heading chaîne numérique", { heading: "90" }],
    ["speed chaîne numérique", { speed: "10" }],
    ["accuracy chaîne numérique", { accuracy: "8" }],
    ["lat booléen", { lat: true }],
    ["lat tableau", { lat: [48.8] }],
    ["lat objet", { lat: { v: 48.8 } }],
    ["heading 360", { heading: 360 }],
    ["heading 359.995", { heading: 359.995 }],
    ["driverId nombre", { driverId: 1 }],
    ["driverId null", { driverId: null }],
  ])("refusée : %s", async (_l, over) => {
    await assertSucceeds(locRef(as.driver(), BOOKING.inProgress).set(fix())); // témoin
    await env.clearFirestore();
    await seed(env);
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix(over)));
  });

  it("bornes incluses acceptées : lat ±90, lng ±180, heading 0 et 359.99, speed 0 et 70, accuracy 0 et 5000", async () => {
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).set(fix({ lat: 90, lng: 180, heading: 0, speed: 0, accuracy: 0 })));
    await assertSucceeds(locRef(as.driver(), BOOKING.inProgress).set(fix({ lat: -90, lng: -180, heading: 359.99, speed: 70, accuracy: 5000 })));
  });
  it("entier et flottant : lat entier accepté (is number)", async () => {
    await assertSucceeds(locRef(as.driver(), BOOKING.assigned).set(fix({ lat: 48, lng: 2 })));
  });
});

describe("lectures par requête", () => {
  beforeEach(async () => {
    await seedLocation(BOOKING.assigned, 1000);
  });
  it("collectionGroup('rideLocations') refusé pour client, chauffeur, admin, anonyme", async () => {
    for (const who of [as.client(), as.driver(), as.admin(), as.anonymous()]) {
      await assertFails(who.firestore().collectionGroup("rideLocations").get());
    }
  });
  it("where(documentId == id) et where(driverId) refusés, même pour le client propriétaire", async () => {
    const col = as.client().firestore().collection("rideLocations");
    await assertFails(col.where("driverId", "==", UID.driver).get());
    await assertFails(col.where("lat", ">", 0).get());
    await assertFails(col.limit(1).get());
  });
  it("sous-collection imbriquée sous rideLocations : refus (aucune règle)", async () => {
    await assertFails(locRef(as.admin(), BOOKING.assigned).collection("history").doc("h").set({ lat: 1 }));
    await assertFails(locRef(as.driver(), BOOKING.assigned).collection("history").doc("h").set({ lat: 1 }));
  });
});

describe("admin", () => {
  it("l'admin lit mais n'écrit ni ne met à jour ; peut effacer", async () => {
    await seedLocation(BOOKING.assigned, 10_000);
    await assertSucceeds(locRef(as.admin(), BOOKING.assigned).get());
    await assertFails(locRef(as.admin(), BOOKING.assigned).update({ lat: 1, ts: ts() }));
    await assertFails(locRef(as.admin(), BOOKING.assigned).set(fix({ driverId: UID.admin })));
    await assertSucceeds(locRef(as.admin(), BOOKING.assigned).delete());
  });
  it("un client ne peut pas se donner un document pour la course d'un autre en le créant lui-même", async () => {
    await assertFails(locRef(as.client2(), BOOKING.assigned).set(fix({ driverId: UID.client2 })));
  });
  it("un chauffeur dont la fiche est supprimée (deleted) ou absente ne peut plus écrire", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("drivers").doc(UID.driver).update({ status: "deleted" });
    });
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix()));
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("drivers").doc(UID.driver).delete();
    });
    await assertFails(locRef(as.driver(), BOOKING.assigned).set(fix()));
  });
});
