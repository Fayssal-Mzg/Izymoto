// Lot « règle role driver » (D-030) : role "driver" sur users/{uid} seulement si drivers/{uid}
// existe après l'écriture (écriture groupée). L'admin garde ses droits ; isAdmin reste interdit.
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

const email = (uid: string) => `${uid}@test.dev`;
const userDoc = (uid: string, role: string) => ({ uid, email: email(uid), role, isAdmin: false, createdAt: new Date() });
const fiche = (uid: string) => ({ uid, email: email(uid), status: "pending", availability: "offline" });
const ctx = (uid: string) => env.authenticatedContext(uid, { email: email(uid) }).firestore();

describe("création de users/{uid}", () => {
  it("client : accepté", async () => {
    const db = ctx("nc1");
    await assertSucceeds(db.collection("users").doc("nc1").set(userDoc("nc1", "client")));
  });

  it("driver sans fiche : refusé", async () => {
    const db = ctx("nd1");
    await assertFails(db.collection("users").doc("nd1").set(userDoc("nd1", "driver")));
  });

  it("driver + fiche dans le même lot : accepté", async () => {
    const db = ctx("nd2");
    const batch = db.batch();
    batch.set(db.collection("users").doc("nd2"), userDoc("nd2", "driver"));
    batch.set(db.collection("drivers").doc("nd2"), fiche("nd2"));
    await assertSucceeds(batch.commit());
  });

  it("driver : la fiche créée avant, dans une écriture séparée, suffit", async () => {
    const db = ctx("nd3");
    await assertSucceeds(db.collection("drivers").doc("nd3").set(fiche("nd3")));
    await assertSucceeds(db.collection("users").doc("nd3").set(userDoc("nd3", "driver")));
  });

  it("driver dans un lot avec la fiche d'un AUTRE uid : refusé", async () => {
    const db = ctx("nd4");
    const batch = db.batch();
    batch.set(db.collection("users").doc("nd4"), userDoc("nd4", "driver"));
    batch.set(db.collection("drivers").doc("autre"), fiche("nd4"));
    await assertFails(batch.commit());
  });
});

describe("mise à jour de role", () => {
  it("client -> driver sans fiche : refusé", async () => {
    await assertFails(as.client2().firestore().collection("users").doc(UID.client2).update({ role: "driver", updatedAt: new Date() }));
    await assertFails(
      as.client2().firestore().collection("users").doc(UID.client2).set({ role: "driver", updatedAt: new Date() }, { merge: true })
    );
  });

  it("client -> driver avec fiche dans le même lot : accepté", async () => {
    const db = ctx(UID.client2);
    const batch = db.batch();
    batch.set(db.collection("users").doc(UID.client2), { role: "driver", updatedAt: new Date() }, { merge: true });
    batch.set(db.collection("drivers").doc(UID.client2), fiche(UID.client2));
    await assertSucceeds(batch.commit());
  });

  it("client -> admin et isAdmin true : toujours refusés, même avec une fiche", async () => {
    const db = as.client2().firestore();
    await assertFails(db.collection("users").doc(UID.client2).update({ role: "admin" }));
    await assertFails(db.collection("users").doc(UID.client2).update({ isAdmin: true }));
    const batch = db.batch();
    batch.set(db.collection("users").doc(UID.client2), { role: "driver", isAdmin: true }, { merge: true });
    batch.set(db.collection("drivers").doc(UID.client2), fiche(UID.client2));
    await assertFails(batch.commit());
  });

  it("constat : candidat refusé (role driver, fiche rejected) ne repasse pas lui-même à client", async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      const db = c.firestore();
      await db.collection("users").doc("rej1").set({ uid: "rej1", email: email("rej1"), role: "driver", isAdmin: false });
      await db.collection("drivers").doc("rej1").set({ uid: "rej1", email: email("rej1"), status: "rejected" });
    });
    await assertFails(ctx("rej1").collection("users").doc("rej1").update({ role: "client" }));
  });

  it("role driver + fiche rejected : mise à jour de phoneNumber autorisée", async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      const db = c.firestore();
      await db.collection("users").doc("rej2").set({ uid: "rej2", email: email("rej2"), role: "driver", isAdmin: false });
      await db.collection("drivers").doc("rej2").set({ uid: "rej2", email: email("rej2"), status: "rejected" });
    });
    await assertSucceeds(ctx("rej2").collection("users").doc("rej2").update({ phoneNumber: "+33611111111", updatedAt: new Date() }));
  });

  it("role driver + fiche absente : mise à jour de phoneNumber autorisée", async () => {
    await env.withSecurityRulesDisabled(async (c) => {
      await c.firestore().collection("users").doc("nof1").set({ uid: "nof1", email: email("nof1"), role: "driver", isAdmin: false });
    });
    await assertSucceeds(ctx("nof1").collection("users").doc("nof1").update({ phoneNumber: "+33611111111", displayName: "Z", updatedAt: new Date() }));
  });

  it("chauffeur existant : mises à jour de profil sans changer role toujours acceptées", async () => {
    await assertSucceeds(as.driver().firestore().collection("users").doc(UID.driver).update({ displayName: "Y", updatedAt: new Date() }));
  });
});

describe("admin", () => {
  it("garde ses droits : crée un users driver, fait passer un client à driver", async () => {
    const db = as.admin().firestore();
    await assertSucceeds(db.collection("users").doc("adm-n1").set(userDoc("adm-n1", "driver")));
    await assertSucceeds(db.collection("users").doc(UID.client2).update({ role: "driver" }));
  });
});
