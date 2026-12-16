// Lot M4a : règles Firestore des données serveur de l'appli Client.
// - `ratings` : lecture admin seulement, aucune écriture client ;
// - collections serveur (devis, liens de partage, compteurs, configuration, lieux enregistrés,
//   clients Stripe) : refus par défaut, y compris pour le propriétaire et pour l'admin.
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { assertFails, assertSucceeds, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { createEnv, seed, UID } from "./helpers";

let env: RulesTestEnvironment;
beforeAll(async () => {
  env = await createEnv();
});
afterAll(async () => {
  await env.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await seed(env);
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    await db.collection("ratings").doc("bk1").set({ bookingId: "bk1", driverId: UID.driver, userId: UID.client, stars: 4, comment: "ok" });
    await db.collection("clientQuotes").doc("q1").set({ uid: UID.client, totalCents: 5000 });
    await db.collection("rideShares").doc("h1").set({ bookingId: "bk1", userId: UID.client });
    await db.collection("clientRateLimits").doc("r1").set({ uid: UID.client, count: 1 });
    await db.collection("settings").doc("pricing").set({ longDistanceKm: 80 });
    await db.collection("users").doc(UID.client).collection("savedPlaces").doc("p1").set({ kind: "home", label: "Domicile" });
    await db.collection("stripeCustomers").doc(UID.client).set({ customerId: "cus_x" });
  });
});

const as = (uid: string) => env.authenticatedContext(uid).firestore();

describe("ratings", () => {
  it("l'admin lit une note (auteur compris)", async () => {
    await assertSucceeds(as(UID.admin).collection("ratings").doc("bk1").get());
  });
  it("le client auteur, un autre client, le chauffeur noté et un visiteur ne lisent pas", async () => {
    await assertFails(as(UID.client).collection("ratings").doc("bk1").get());
    await assertFails(as(UID.client2).collection("ratings").doc("bk1").get());
    await assertFails(as(UID.driver).collection("ratings").doc("bk1").get());
    await assertFails(env.unauthenticatedContext().firestore().collection("ratings").doc("bk1").get());
  });
  it("aucune liste (requête) pour le chauffeur ni le client", async () => {
    await assertFails(as(UID.driver).collection("ratings").where("driverId", "==", UID.driver).get());
    await assertFails(as(UID.client).collection("ratings").where("userId", "==", UID.client).get());
  });
  it("aucune écriture client, chauffeur ni admin (création, modification, suppression)", async () => {
    for (const uid of [UID.client, UID.driver, UID.admin]) {
      await assertFails(as(uid).collection("ratings").doc("new").set({ bookingId: "x", userId: uid, stars: 5 }));
      await assertFails(as(uid).collection("ratings").doc("bk1").update({ stars: 5 }));
      await assertFails(as(uid).collection("ratings").doc("bk1").delete());
    }
  });
});

describe("collections serveur : refus par défaut", () => {
  const targets: Array<[string, (db: ReturnType<typeof as>) => ReturnType<ReturnType<typeof as>["doc"]>]> = [
    ["clientQuotes", (db) => db.collection("clientQuotes").doc("q1")],
    ["rideShares", (db) => db.collection("rideShares").doc("h1")],
    ["clientRateLimits", (db) => db.collection("clientRateLimits").doc("r1")],
    ["settings/pricing", (db) => db.collection("settings").doc("pricing")],
    ["users/{uid}/savedPlaces", (db) => db.collection("users").doc(UID.client).collection("savedPlaces").doc("p1")],
    ["stripeCustomers", (db) => db.collection("stripeCustomers").doc(UID.client)],
  ];
  for (const [name, doc] of targets) {
    it(`${name} : ni lecture ni écriture (propriétaire, autre client, chauffeur, admin, visiteur)`, async () => {
      for (const db of [as(UID.client), as(UID.client2), as(UID.driver), as(UID.admin), env.unauthenticatedContext().firestore()]) {
        await assertFails(doc(db).get());
        await assertFails(doc(db).set({ x: 1 }));
        await assertFails(doc(db).delete());
      }
    });
  }
  it("un client ne crée pas de lieu enregistré dans son propre compte", async () => {
    await assertFails(as(UID.client).collection("users").doc(UID.client).collection("savedPlaces").doc("p2").set({ kind: "work", label: "Bureau" }));
  });
});
