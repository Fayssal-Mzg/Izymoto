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

// --- Compléments QA (lot IBAN journalisé) -------------------------------------------------------

describe("QA : quota, suppression/recréation, set complet", () => {
  const driverRef = () => as.driver().firestore().collection("drivers").doc(UID.driver);

  it("le chauffeur ne peut écrire ni bankChangeQuota (update, set merge, sous-champ) ni le remettre à zéro", async () => {
    await assertFails(driverRef().update({ bankChangeQuota: { windowStart: 0, count: 0 } }));
    await assertFails(driverRef().update({ "bankChangeQuota.count": 0 }));
    await assertFails(driverRef().set({ bankChangeQuota: { windowStart: 0, count: 0 } }, { merge: true }));
    await assertFails(driverRef().update({ firstName: "Paul", bankChangeQuota: null }));
  });

  it("le chauffeur ne peut pas supprimer sa fiche pour la recréer (delete réservé à l'admin)", async () => {
    await assertFails(driverRef().delete());
  });

  it("après suppression par l'admin, le chauffeur ne recrée pas sa fiche avec bank rempli, mais la recrée vide", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("drivers").doc(UID.driver).delete();
    });
    const base = { uid: UID.driver, email: "driverOk@test.dev", status: "pending", availability: "offline", documents: {} };
    const db = env.authenticatedContext(UID.driver, { email: "driverOk@test.dev" }).firestore();
    await assertFails(db.collection("drivers").doc(UID.driver).set({ ...base, bank: NEW_BANK }));
    await assertFails(db.collection("drivers").doc(UID.driver).set({ ...base, bank: { ...EMPTY_BANK, bic: "COBADEFF" } }));
    await assertFails(db.collection("drivers").doc(UID.driver).set({ ...base, bankChangeQuota: { windowStart: 0, count: 0 } }));
    await assertSucceeds(db.collection("drivers").doc(UID.driver).set({ ...base, bank: EMPTY_BANK }));
  });

  it("admin : set complet (sans merge) de la fiche avec bank modifié, supprimé ou ajouté refusé ; bank identique accepté", async () => {
    const ref = as.admin().firestore().collection("drivers").doc(UID.driver);
    const current = (await ref.get()).data()!;
    await assertFails(ref.set({ ...current, bank: NEW_BANK }));
    await assertFails(ref.set({ ...current, bank: { ...current.bank, iban: "" } }));
    const { bank: _bank, ...withoutBank } = current;
    void _bank;
    await assertFails(ref.set(withoutBank));
    await assertSucceeds(ref.set({ ...current, firstName: "Admin édite" }));
  });

  it("admin : bankChangeQuota n'est plus écrivable depuis le client (comportement volontairement changé), ni avec bank", async () => {
    const ref = as.admin().firestore().collection("drivers").doc(UID.driver);
    await assertFails(ref.update({ bankChangeQuota: { windowStart: 1, count: 0 } }));
    await assertFails(ref.update({ bankChangeQuota: { windowStart: 1, count: 0 }, "bank.bic": "COBADEFF" }));
  });

  // CRITÈRE 1 du plan (« ni chauffeur ni admin n'écrivent bank depuis le client ») : la règle `create` garde
  // `isAdmin() || ...`, donc l'admin peut contourner la route journalisée en supprimant la fiche puis en la
  // recréant avec un autre bank (ou en créant la fiche d'un uid sans fiche). `it.fails` : le test passe tant que
  // le trou existe ; il échouera (signal) le jour où la règle est corrigée -> retirer alors `.fails`.
  it("admin create avec bank rempli refusé (uid sans fiche) ; bank vide ou absent accepté", async () => {
    await assertFails(
      as.admin().firestore().collection("drivers").doc("ghostDriver").set({ uid: "ghostDriver", status: "active", bank: NEW_BANK })
    );
    await assertSucceeds(as.admin().firestore().collection("drivers").doc("ghostDriver").set({ uid: "ghostDriver", status: "active" }));
  });

  it("suppression de fiche refusée à l'admin comme au chauffeur (Admin SDK seulement)", async () => {
    await assertFails(as.admin().firestore().collection("drivers").doc(UID.driver).delete());
    await assertFails(as.driver().firestore().collection("drivers").doc(UID.driver).delete());
    await assertFails(as.driverPending().firestore().collection("drivers").doc(UID.driverPending).delete());
  });

  it("après suppression côté serveur, l'admin ne recrée pas la fiche avec bank rempli ou bankChangeQuota", async () => {
    const ref = as.admin().firestore().collection("drivers").doc(UID.driver);
    const current = (await ref.get()).data()!;
    await env.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("drivers").doc(UID.driver).delete();
    });
    await assertFails(ref.set({ ...current, bank: NEW_BANK }));
    await assertFails(ref.set({ ...current, bankChangeQuota: { windowStart: 0, count: 0 } }));
    await assertSucceeds(ref.set({ ...current, bank: EMPTY_BANK }));
  });
});
