// QA lot M3a : écritures hostiles du chauffeur sur sa fiche (availability et documents réservés au serveur).
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { assertFails, assertSucceeds, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { actors, createEnv, seed, UID } from "./helpers";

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

const doc = (path: string) => ({ path, filename: "f.pdf", uploadedAt: new Date() });

describe("fiche chauffeur : contournements de la règle M3a", () => {
  const own = () => as.driver().firestore().collection("drivers").doc(UID.driver);
  const pending = () => as.driverPending().firestore().collection("drivers").doc(UID.driverPending);

  // Témoin : « seed » met le chauffeur actif en online ; réécrire la même valeur ne change rien (affectedKeys vide).
  it("set avec merge sur availability refusé (chauffeur actif et en attente), le profil par set merge reste permis", async () => {
    await assertFails(own().set({ availability: "offline" }, { merge: true }));
    await assertFails(own().set({ availability: "busy", updatedAt: new Date() }, { merge: true }));
    await assertFails(pending().set({ availability: "online" }, { merge: true }));
    await assertSucceeds(own().set({ firstName: "Paul", updatedAt: new Date() }, { merge: true }));
  });

  it("set avec merge sur documents refusé (champ, clé imbriquée, mergeFields)", async () => {
    await assertFails(own().set({ documents: { rib: doc(`drivers/${UID.driver}/rib_1_r.pdf`) } }, { merge: true }));
    await assertFails(own().set({ documents: { rib: null } }, { merge: true }));
    await assertFails(
      own().set({ documents: { rib: doc(`drivers/${UID.driver}/rib_1_r.pdf`) }, firstName: "X" }, { mergeFields: ["documents.rib", "firstName"] })
    );
  });

  it("update partiel : documents (clé pointée, map vide, suppression) refusés même mêlés à un champ permis", async () => {
    await assertFails(own().update({ "documents.rib": doc(`drivers/${UID.driver}/rib_1_r.pdf`), firstName: "P" }));
    await assertFails(own().update({ documents: { rib: null }, updatedAt: new Date() }));
    await assertFails(pending().update({ "documents.identityCard": doc(`drivers/${UID.driverPending}/identityCard_1_a.pdf`) }));
  });

  it("le chauffeur ne s'active pas : status active refusé en update, en set merge et à la création", async () => {
    await assertFails(pending().update({ status: "active" }));
    await assertFails(pending().update({ status: "active", availability: "online" }));
    await assertFails(pending().set({ status: "active" }, { merge: true }));
    await assertFails(pending().set({ status: "pending", availability: "online" }, { merge: true }));
    const fresh = env.authenticatedContext("newDrv", { email: "newDrv@test.dev" }).firestore().collection("drivers").doc("newDrv");
    await assertFails(
      fresh.set({
        uid: "newDrv", email: "newDrv@test.dev", status: "active", availability: "offline", documents: {},
        firstName: "A", lastName: "B", phone: "+33600000000", createdAt: new Date(), updatedAt: new Date(),
      })
    );
    await assertFails(
      fresh.set({
        uid: "newDrv", email: "newDrv@test.dev", status: "pending", availability: "online", documents: {},
        firstName: "A", lastName: "B", phone: "+33600000000", createdAt: new Date(), updatedAt: new Date(),
      })
    );
  });

  it("l'admin garde la main sur availability et documents (témoin)", async () => {
    const a = as.admin().firestore().collection("drivers").doc(UID.driverPending);
    await assertSucceeds(a.set({ availability: "offline" }, { merge: true }));
    await assertSucceeds(a.update({ "documents.rib": null }));
  });
});
