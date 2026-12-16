// Lot M4b2 : `phoneVerified` (et les champs associés) ne s'écrivent que par le serveur (Admin SDK). Un client ne peut
// ni les créer, ni les modifier, ni les supprimer ; les compteurs de SMS (phoneSendLimits) lui sont fermés.
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { assertFails, assertSucceeds, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { buildNewProfile, buildProfileUpdate } from "../../mobile/apps/client/src/profile";
import { createEnv, ts } from "./helpers";

let env: RulesTestEnvironment;
beforeAll(async () => {
  env = await createEnv();
});
afterAll(async () => {
  await env.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
});

const UID = "phoneClient1";
const ref = (uid = UID, as = uid) => env.authenticatedContext(as).firestore().collection("users").doc(uid);
const seedVerified = () =>
  env.withSecurityRulesDisabled(async (c) => {
    await c.firestore().collection("users").doc(UID).set({
      uid: UID,
      role: "client",
      isAdmin: false,
      displayName: "Ada L",
      phoneNumber: "+33612345678",
      phoneVerified: true,
      phoneVerifiedNumber: "+33612345678",
    });
  });
const seedPlain = () =>
  env.withSecurityRulesDisabled(async (c) => {
    await c.firestore().collection("users").doc(UID).set({ uid: UID, role: "client", isAdmin: false, displayName: "Ada L", phoneNumber: "+33612345678" });
  });

describe("phoneVerified non modifiable par le client", () => {
  it("création avec phoneVerified : refusée", async () => {
    const p = { ...buildNewProfile({ uid: UID, email: "a@b.fr", displayName: "Ada L", photoURL: null, phoneNumber: "+33612345678" }, ts()), phoneVerified: true };
    await assertFails(ref().set(p));
  });

  it("création avec phoneVerifiedNumber : refusée", async () => {
    const p = { ...buildNewProfile({ uid: UID, email: "a@b.fr", displayName: "Ada L", photoURL: null, phoneNumber: "+33612345678" }, ts()), phoneVerifiedNumber: "+33612345678" };
    await assertFails(ref().set(p));
  });

  it("création du profil tel que l'appli le construit (sans phoneVerified) : acceptée", async () => {
    await assertSucceeds(ref().set(buildNewProfile({ uid: UID, email: "a@b.fr", displayName: "Ada L", photoURL: null, phoneNumber: "+33612345678" }, ts())));
  });

  it("mise à jour : passer phoneVerified à true : refusé", async () => {
    await seedPlain();
    await assertFails(ref().update({ phoneVerified: true, updatedAt: ts() }));
  });

  it("mise à jour : phoneVerified true joint à une écriture légitime : refusé", async () => {
    await seedPlain();
    await assertFails(ref().update({ ...buildProfileUpdate({ phoneNumber: "+33612345678" }, ts()), phoneVerified: true }));
  });

  it("mise à jour : écraser phoneVerifiedNumber, phoneVerifiedAt : refusé", async () => {
    await seedVerified();
    await assertFails(ref().update({ phoneVerifiedNumber: "+33700000000", updatedAt: ts() }));
    await assertFails(ref().update({ phoneVerifiedAt: ts(), updatedAt: ts() }));
  });

  it("mise à jour : repasser phoneVerified à false ou le supprimer : refusé", async () => {
    await seedVerified();
    await assertFails(ref().update({ phoneVerified: false, updatedAt: ts() }));
  });

  it("remplacement complet (set) du document : refusé", async () => {
    await seedVerified();
    await assertFails(ref().set({ uid: UID, role: "client", isAdmin: false, phoneVerified: true }));
  });

  it("un autre compte ne peut rien écrire sur ce profil", async () => {
    await seedPlain();
    await assertFails(ref(UID, "intrus").update({ phoneVerified: true, updatedAt: ts() }));
  });

  it("le client modifie encore son téléphone (le numéro vérifié ne change pas : le profil n'est plus « vérifié » côté lecture)", async () => {
    await seedVerified();
    await assertSucceeds(ref().update(buildProfileUpdate({ phoneNumber: "+33798765432" }, ts())));
  });
});

describe("collection des compteurs SMS", () => {
  it("lecture et écriture refusées au client", async () => {
    const db = env.authenticatedContext(UID).firestore();
    await assertFails(db.collection("phoneSendLimits").doc(`u_${UID}`).set({ sends: [] }));
    await assertFails(db.collection("phoneSendLimits").doc(`u_${UID}`).get());
  });
});
