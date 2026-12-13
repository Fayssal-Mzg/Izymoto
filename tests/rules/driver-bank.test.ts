// Lot « IBAN journalisé » : `bank` n'est plus écrit depuis le client, ni par le chauffeur ni par l'admin
// (route serveur journalisée). Création : `bank` absent ou vide. auditLogs reste fermé.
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

const NEW_BANK = { iban: "DE89370400440532013000", bic: "COBADEFF", accountHolder: "Pirate" };
const SAME_BANK = { iban: "FR7600000000000000000000000", bic: "TESTFRPP", accountHolder: "Test Driver" };
const EMPTY_BANK = { iban: "", bic: "", accountHolder: "" };

for (const [label, uid, ctx] of [
  ["chauffeur actif", UID.driver, () => as.driver()],
  ["chauffeur en attente", UID.driverPending, () => as.driverPending()],
] as const) {
  describe(`${label} : écriture de bank`, () => {
    const ref = () => ctx().firestore().collection("drivers").doc(uid);

    it("update bank, bank.iban, set merge et update groupé avec le profil refusés", async () => {
      await assertFails(ref().update({ bank: NEW_BANK }));
      await assertFails(ref().update({ bank: NEW_BANK, updatedAt: new Date() }));
      await assertFails(ref().update({ "bank.iban": NEW_BANK.iban }));
      await assertFails(ref().update({ "bank.accountHolder": "Pirate", updatedAt: new Date() }));
      await assertFails(ref().set({ bank: NEW_BANK }, { merge: true }));
      await assertFails(ref().set({ bank: { iban: NEW_BANK.iban } }, { merge: true }));
      await assertFails(ref().update({ firstName: "Paul", bank: NEW_BANK }));
    });

    it("bank vidé ou supprimé refusé", async () => {
      await assertFails(ref().update({ bank: {} }));
      await assertFails(ref().update({ bank: null }));
      await assertFails(ref().update({ bank: EMPTY_BANK }));
    });

    it("témoins : profil, moto et bank identique (inchangé) restent acceptés", async () => {
      await assertSucceeds(ref().update({ firstName: "Paul", updatedAt: new Date() }));
      await assertSucceeds(ref().update({ "moto.plate": "AB-123-CD", updatedAt: new Date() }));
      await assertSucceeds(ref().update({ bank: SAME_BANK, updatedAt: new Date() }));
    });
  });
}

describe("création de la fiche chauffeur", () => {
  const base = (uid: string) => ({
    uid,
    email: `${uid}@test.dev`,
    status: "pending",
    availability: "offline",
    documents: {},
  });
  const create = async (data: Record<string, unknown>) => {
    const uid = "newDriver";
    const db = env.authenticatedContext(uid, { email: `${uid}@test.dev` }).firestore();
    return db.collection("drivers").doc(uid).set({ ...base(uid), ...data });
  };

  it("bank absent ou vide accepté", async () => {
    await assertSucceeds(create({}));
    await env.clearFirestore();
    await assertSucceeds(create({ bank: EMPTY_BANK }));
  });

  it("bank rempli, avec clé en plus, vide {} ou null refusé", async () => {
    await assertFails(create({ bank: NEW_BANK }));
    await assertFails(create({ bank: { ...EMPTY_BANK, iban: "x" } }));
    await assertFails(create({ bank: { ...EMPTY_BANK, extra: "x" } }));
    await assertFails(create({ bank: {} }));
    await assertFails(create({ bank: null }));
  });
});

describe("admin", () => {
  const ref = () => as.admin().firestore().collection("drivers").doc(UID.driver);

  it("update de bank refusé (clé, sous-champ, set merge)", async () => {
    await assertFails(ref().update({ bank: NEW_BANK }));
    await assertFails(ref().update({ "bank.iban": NEW_BANK.iban }));
    await assertFails(ref().update({ status: "active", bank: NEW_BANK }));
    await assertFails(ref().set({ bank: NEW_BANK }, { merge: true }));
  });

  it("témoins : statut, documents.rib et disponibilité restent modifiables par l'admin", async () => {
    await assertSucceeds(ref().update({ status: "suspended", rejectionReason: "test", updatedAt: new Date() }));
    await assertSucceeds(ref().update({ "documents.rib": null }));
    await assertSucceeds(ref().update({ availability: "offline" }));
  });
});

describe("auditLogs et fiches d'autrui", () => {
  it("auditLogs fermé en lecture et en écriture pour chauffeur, client et admin", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("auditLogs").doc("a1").set({ action: "driver.bank.update", targetUid: UID.driver });
    });
    for (const c of [as.driver(), as.client(), as.admin(), as.anonymous()]) {
      const db = c.firestore();
      await assertFails(db.collection("auditLogs").doc("a1").get());
      await assertFails(db.collection("auditLogs").get());
      await assertFails(db.collection("auditLogs").doc("a2").set({ action: "x" }));
      await assertFails(db.collection("auditLogs").doc("a1").delete());
    }
  });

  it("la fiche d'un autre chauffeur reste illisible et non modifiable", async () => {
    const other = as.driver2().firestore().collection("drivers").doc(UID.driver);
    await assertFails(other.get());
    await assertFails(other.update({ bank: NEW_BANK }));
    await assertFails(other.update({ firstName: "Pirate" }));
  });
});
