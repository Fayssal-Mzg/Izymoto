// QA hostile M4b2 : `phoneVerified*` jamais écrivable par le client (tous profils), `phoneSendLimits` fermée à tous
// (admin compris, anonyme compris). Complète tests/rules/phone-verified.test.ts.
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import firebase from "firebase/compat/app";
import { assertFails, assertSucceeds, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { COMPANY_A, UID, createEnv, seed, ts } from "./helpers";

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
});

const FIELDS = ["phoneVerified", "phoneVerifiedNumber", "phoneVerifiedAt"] as const;
const val = (f: string) => (f === "phoneVerified" ? true : f === "phoneVerifiedAt" ? ts() : "+33600000001");
const users = (as: string, target: string) => env.authenticatedContext(as).firestore().collection("users").doc(target);

describe("phoneVerified* : aucun profil ne peut l'écrire, ni le supprimer", () => {
  it.each([UID.client, UID.driver, UID.ownerA, UID.memberA])("update de chaque champ refusé pour %s", async (uid) => {
    for (const f of FIELDS) await assertFails(users(uid, uid).update({ [f]: val(f), updatedAt: ts() }));
  });

  it("set avec merge refusé (création de champ)", async () => {
    for (const f of FIELDS) await assertFails(users(UID.client, UID.client).set({ [f]: val(f) }, { merge: true }));
  });

  it("deleteField sur un champ vérifié existant refusé", async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await c.firestore().collection("users").doc(UID.client).update({ phoneVerified: true, phoneVerifiedNumber: "+33600000001", phoneVerifiedAt: new Date() });
    });
    for (const f of FIELDS) await assertFails(users(UID.client, UID.client).update({ [f]: firebase.firestore.FieldValue.delete(), updatedAt: ts() }));
  });

  it("un collègue d'entreprise, un chauffeur, un autre client ne peuvent pas écrire sur le profil d'un tiers", async () => {
    for (const as of [UID.memberA, UID.ownerA, UID.driver, UID.client2]) {
      await assertFails(users(as, UID.client).update({ phoneVerified: true, updatedAt: ts() }));
    }
  });

  it("l'administrateur d'entreprise (non admin Izymoto) ne peut pas vérifier un salarié", async () => {
    await assertFails(users(UID.ownerA, UID.memberA).update({ phoneVerified: true, updatedAt: ts() }));
    void COMPANY_A;
  });

  it("anonyme (non connecté) : refusé", async () => {
    await assertFails(env.unauthenticatedContext().firestore().collection("users").doc(UID.client).update({ phoneVerified: true }));
  });

  it("changer son téléphone (champ de profil légitime) reste permis", async () => {
    await assertSucceeds(users(UID.client, UID.client).update({ phoneNumber: "+33700000001", updatedAt: ts() }));
  });
});

describe("phoneSendLimits : fermée à tout le monde côté client", () => {
  const targets = ["u_client1", "n_abc", "d_abc"];
  it.each([["client", UID.client], ["chauffeur actif", UID.driver], ["admin Izymoto", UID.admin], ["admin d'entreprise", UID.ownerA]])(
    "%s : lecture, liste, création, mise à jour, suppression refusées",
    async (_n, uid) => {
      const col = env.authenticatedContext(uid).firestore().collection("phoneSendLimits");
      for (const id of targets) {
        await assertFails(col.doc(id).get());
        await assertFails(col.doc(id).set({ sends: [], expiresAt: new Date() }));
        await assertFails(col.doc(id).update({ sends: [] }));
        await assertFails(col.doc(id).delete());
      }
      await assertFails(col.get());
      await assertFails(col.where("sends", "==", []).get());
    }
  );

  it("anonyme : tout refusé", async () => {
    const col = env.unauthenticatedContext().firestore().collection("phoneSendLimits");
    await assertFails(col.doc("u_x").get());
    await assertFails(col.doc("u_x").set({ sends: [] }));
  });

  it("un document existant (posé par le serveur) reste illisible et non modifiable par son compte", async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await c.firestore().collection("phoneSendLimits").doc(`u_${UID.client}`).set({ sends: [1], numbers: {}, expiresAt: new Date() });
    });
    const d = env.authenticatedContext(UID.client).firestore().collection("phoneSendLimits").doc(`u_${UID.client}`);
    await assertFails(d.get());
    await assertFails(d.update({ sends: [] }));
    await assertFails(d.delete());
  });
});
