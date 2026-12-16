// M4b1 QA : le document users/{uid} tel que l'appli Client le construit (mobile/apps/client/src/profile.ts)
// face aux règles Firestore (émulateur demo-izymoto).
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

const UID_NEW = "newClient1";
const ref = (uid: string, as = uid) => env.authenticatedContext(as).firestore().collection("users").doc(uid);
const newProfile = (uid = UID_NEW) =>
  buildNewProfile({ uid, email: "ada@example.fr", displayName: "Ada Lovelace", photoURL: null, phoneNumber: "+33612345678" }, ts());

describe("profil client M4b1 contre les règles", () => {
  it("création telle que l'appli la construit : acceptée", async () => {
    await assertSucceeds(ref(UID_NEW).set(newProfile()));
  });

  it("création avec email et photoURL null (compte Apple masqué) : acceptée", async () => {
    const p = buildNewProfile({ uid: UID_NEW, email: null, displayName: "Ada L", photoURL: null, phoneNumber: "+33712345678" }, ts());
    await assertSucceeds(ref(UID_NEW).set(p));
  });

  it("mise à jour du téléphone (updateClientPhone) : acceptée", async () => {
    await assertSucceeds(ref(UID_NEW).set(newProfile()));
    await assertSucceeds(ref(UID_NEW).update(buildProfileUpdate({ phoneNumber: "+33798765432" }, ts())));
  });

  it("complétion du nom + téléphone (saveClientProfile sur compte existant) : acceptée", async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await c.firestore().collection("users").doc(UID_NEW).set({ uid: UID_NEW, email: "a@b.fr", role: "client", isAdmin: false });
    });
    await assertSucceeds(ref(UID_NEW).update(buildProfileUpdate({ phoneNumber: "+33612345678", displayName: "Ada L" }, ts())));
  });

  it("création avec isAdmin true : refusée", async () => {
    await assertFails(ref(UID_NEW).set({ ...newProfile(), isAdmin: true }));
  });

  it("création avec isAdmin en chaîne \"false\" : refusée", async () => {
    await assertFails(ref(UID_NEW).set({ ...newProfile(), isAdmin: "false" }));
  });

  it("clé hors liste (companyId, companyRole, walletBalance) à la création : refusée", async () => {
    for (const extra of [{ companyId: "companyA" }, { companyRole: "admin" }, { walletBalance: 1000 }, { driverStatus: "approved" }]) {
      await assertFails(ref(UID_NEW).set({ ...newProfile(), ...extra }));
    }
  });

  it("uid du document différent de l'uid authentifié : refusé", async () => {
    await assertFails(ref(UID_NEW).set({ ...newProfile(), uid: "autre" }));
  });

  it("création du profil d'un autre uid : refusée", async () => {
    await assertFails(ref("victime", UID_NEW).set(newProfile("victime")));
  });

  it("anonyme : création refusée", async () => {
    await assertFails(env.unauthenticatedContext().firestore().collection("users").doc(UID_NEW).set(newProfile()));
  });

  it("mise à jour du profil d'un autre uid : refusée", async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await c.firestore().collection("users").doc("victime").set({ uid: "victime", role: "client", isAdmin: false });
    });
    await assertFails(ref("victime", UID_NEW).update(buildProfileUpdate({ phoneNumber: "+33600000000" }, ts())));
  });

  it("lecture du profil d'un autre uid : refusée", async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await c.firestore().collection("users").doc("victime").set({ uid: "victime", role: "client" });
    });
    await assertFails(ref("victime", UID_NEW).get());
  });

  it("mise à jour hors liste (isAdmin, companyId, uid) : refusée", async () => {
    await assertSucceeds(ref(UID_NEW).set(newProfile()));
    await assertFails(ref(UID_NEW).update({ isAdmin: true, updatedAt: ts() }));
    await assertFails(ref(UID_NEW).update({ companyId: "companyA", updatedAt: ts() }));
    await assertFails(ref(UID_NEW).update({ uid: "autre" }));
  });

  // CONSTAT (pas un défaut de l'appli) : les règles acceptent role "driver" à la création ET le passage client -> driver
  // sur son propre profil. C'est voulu pour l'inscription chauffeur (fiche drivers/{uid} « pending », validée par admin) ;
  // l'accès chauffeur réel dépend de drivers/{uid}.status, pas de users.role. On documente le comportement actuel.
  it("CONSTAT : les règles acceptent role driver créé directement par un client", async () => {
    await assertSucceeds(ref(UID_NEW).set({ ...newProfile(), role: "driver" }));
  });

  it("rôle inconnu à la création (admin, superuser) : refusé", async () => {
    await assertFails(ref(UID_NEW).set({ ...newProfile(), role: "admin" }));
    await assertFails(ref(UID_NEW).set({ ...newProfile(), role: "superuser" }));
  });
});
