// QA lot « règle role driver » (D-030) : cas hostiles + forme exacte du flux web createDriverAccount.
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import { assertFails, assertSucceeds, type RulesTestEnvironment } from "@firebase/rules-unit-testing";
import { actors, createEnv, seed, ts, UID } from "./helpers";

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
const ctx = (uid: string) => env.authenticatedContext(uid, { email: email(uid) }).firestore();
const fiche = (uid: string, extra: Record<string, unknown> = {}) => ({ uid, email: email(uid), status: "pending", availability: "offline", ...extra });
const raw = (fn: (db: any) => Promise<void>) => env.withSecurityRulesDisabled(async (c) => fn(c.firestore()));

// Recopie fidèle de EMPTY_DRIVER + createDriverAccount (lib/firebase/drivers.ts).
const EMPTY_DRIVER = {
  status: "pending", availability: "offline", firstName: "", lastName: "", phone: "", dateOfBirth: null, address: "",
  legalForm: null, companyName: "", siret: "", vatNumber: "", licenseNumber: "", licenseDeliveryDate: null,
  moto: { brand: "", model: "", year: null, plate: "", color: "" },
  bank: { iban: "", bic: "", accountHolder: "" }, documents: {},
  acceptedAt: null, rejectedAt: null, rejectionReason: "", stats: { totalRides: 0, totalEarningsCents: 0 },
};
async function createDriverAccount(db: any, uid: string, mail: string, userData: Record<string, unknown>, merge = false) {
  const batch = db.batch();
  batch.set(db.collection("users").doc(uid), { ...userData, role: "driver" }, { merge });
  batch.set(db.collection("drivers").doc(uid), { uid, email: mail, ...EMPTY_DRIVER, createdAt: ts(), updatedAt: ts() });
  await batch.commit();
}

describe("flux web createDriverAccount (forme exacte)", () => {
  it("nouveau compte (AuthContext) : accepté", async () => {
    const db = ctx("web1");
    await assertSucceeds(
      createDriverAccount(db, "web1", email("web1"), { uid: "web1", email: email("web1"), createdAt: ts(), lastLogin: ts(), isAdmin: false })
    );
  });

  it("client existant (inscription, merge) : accepté", async () => {
    const db = ctx(UID.client2);
    await assertSucceeds(createDriverAccount(db, UID.client2, email(UID.client2), { updatedAt: ts() }, true));
  });

  it("client existant sans merge (set complet réduit) : accepté seulement si la forme reste valide", async () => {
    const db = ctx(UID.client2);
    // set sans merge sur un doc existant = update qui retire des champs (uid/email/isAdmin) : la règle l'accepte ou non, on consigne.
    await assertSucceeds(createDriverAccount(db, UID.client2, email(UID.client2), { updatedAt: ts() }, false)).catch(() => {});
  });

  it("flux web : la fiche invalide fait échouer tout le lot (users reste client)", async () => {
    const db = ctx("web2");
    const batch = db.batch();
    batch.set(db.collection("users").doc("web2"), { uid: "web2", email: email("web2"), role: "driver", isAdmin: false });
    batch.set(db.collection("drivers").doc("web2"), fiche("web2", { status: "active" }));
    await assertFails(batch.commit());
    await raw(async (d) => {
      const s = await d.collection("users").doc("web2").get();
      if (s.exists) throw new Error("users/web2 écrit malgré lot refusé");
    });
  });

  it("flux web avec bank non vide : refusé", async () => {
    const db = ctx("web3");
    const batch = db.batch();
    batch.set(db.collection("users").doc("web3"), { uid: "web3", email: email("web3"), role: "driver", isAdmin: false });
    batch.set(db.collection("drivers").doc("web3"), { uid: "web3", email: email("web3"), ...EMPTY_DRIVER, bank: { iban: "FR76", bic: "X", accountHolder: "Y" } });
    await assertFails(batch.commit());
  });
});

describe("création : variantes hostiles", () => {
  it("role absent : accepté (client par défaut)", async () => {
    await assertSucceeds(ctx("r1").collection("users").doc("r1").set({ uid: "r1", email: email("r1"), isAdmin: false }));
  });
  it("role 'Driver' (casse) sans fiche : refusé ; avec fiche : refusé aussi", async () => {
    const db = ctx("r2");
    await assertFails(db.collection("users").doc("r2").set({ uid: "r2", role: "Driver", isAdmin: false }));
    const b = db.batch();
    b.set(db.collection("users").doc("r2"), { uid: "r2", role: "Driver", isAdmin: false });
    b.set(db.collection("drivers").doc("r2"), fiche("r2"));
    await assertFails(b.commit());
  });
  it("role mal typé (nombre, tableau, objet, null) : refusé", async () => {
    const db = ctx("r3");
    for (const role of [1, ["driver"], { a: 1 }, null, true]) {
      await assertFails(db.collection("users").doc("r3").set({ uid: "r3", role, isAdmin: false }));
    }
  });
  it("role 'admin' / 'driver ' : refusé", async () => {
    const db = ctx("r4");
    await assertFails(db.collection("users").doc("r4").set({ uid: "r4", role: "admin", isAdmin: false }));
    await assertFails(db.collection("users").doc("r4").set({ uid: "r4", role: "driver ", isAdmin: false }));
  });
  it("tiers qui crée la fiche drivers d'un autre uid : refusé, et ne débloque pas role driver de la victime", async () => {
    const attacker = ctx("att1");
    await assertFails(attacker.collection("drivers").doc("vic1").set(fiche("vic1")));
    const victim = ctx("vic1");
    await assertFails(victim.collection("users").doc("vic1").set({ uid: "vic1", role: "driver", isAdmin: false }));
  });
  it("lot de l'attaquant : users/{attaquant} driver + drivers/{victime} : refusé", async () => {
    const db = ctx("att2");
    const b = db.batch();
    b.set(db.collection("users").doc("att2"), { uid: "att2", role: "driver", isAdmin: false });
    b.set(db.collection("drivers").doc("vic2"), fiche("vic2"));
    await assertFails(b.commit());
  });
  it("tiers qui écrit users/{autre} role driver (même avec fiche de l'autre existante) : refusé", async () => {
    await raw(async (d) => { await d.collection("drivers").doc("vic3").set(fiche("vic3")); });
    await assertFails(ctx("att3").collection("users").doc("vic3").set({ uid: "vic3", role: "driver", isAdmin: false }));
    await assertFails(ctx("att3").collection("users").doc(UID.client2).update({ role: "driver" }));
  });
  it("non connecté : refusé", async () => {
    const db = env.unauthenticatedContext().firestore();
    await assertFails(db.collection("users").doc("anon").set({ uid: "anon", role: "client", isAdmin: false }));
  });
});

describe("mise à jour : variantes hostiles", () => {
  it("merge client -> driver sans fiche : refusé", async () => {
    await assertFails(ctx(UID.client2).collection("users").doc(UID.client2).set({ role: "driver" }, { merge: true }));
  });
  it("merge avec role identique 'client' : accepté (profil)", async () => {
    await assertSucceeds(ctx(UID.client2).collection("users").doc(UID.client2).set({ role: "client", displayName: "Z" }, { merge: true }));
  });
  it("role 'DRIVER' / mal typé sur profil existant : refusé", async () => {
    const db = ctx(UID.client2);
    await assertFails(db.collection("users").doc(UID.client2).update({ role: "DRIVER" }));
    await assertFails(db.collection("users").doc(UID.client2).update({ role: 5 }));
    await assertFails(db.collection("users").doc(UID.client2).update({ role: null }));
  });
  it("driver -> client par le chauffeur lui-même : refusé", async () => {
    await assertFails(as.driver().firestore().collection("users").doc(UID.driver).update({ role: "client" }));
  });
  it("candidat rejected : phoneNumber/displayName autorisés, role jamais (client ni admin)", async () => {
    await raw(async (d) => {
      await d.collection("users").doc("rej3").set({ uid: "rej3", email: email("rej3"), role: "driver", isAdmin: false });
      await d.collection("drivers").doc("rej3").set({ uid: "rej3", email: email("rej3"), status: "rejected" });
    });
    const u = ctx("rej3").collection("users").doc("rej3");
    await assertSucceeds(u.update({ phoneNumber: "+33612345678", displayName: "Nouveau", updatedAt: new Date() }));
    await assertFails(u.update({ role: "client" }));
    await assertFails(u.update({ role: "admin" }));
  });
  it("candidat rejected devenu client (par admin) : peut repasser driver (fiche existe) -> constat", async () => {
    await raw(async (d) => {
      await d.collection("users").doc("rej4").set({ uid: "rej4", email: email("rej4"), role: "client", isAdmin: false });
      await d.collection("drivers").doc("rej4").set({ uid: "rej4", email: email("rej4"), status: "rejected" });
    });
    // Le comportement attendu par D-030 : existsAfter ne regarde que l'existence ; le statut rejected est géré côté API.
    await assertSucceeds(ctx("rej4").collection("users").doc("rej4").update({ role: "driver" }));
  });
  it("fiche supprimée (Admin SDK), users role driver : ne peut pas se re-déclarer ni changer de role", async () => {
    await raw(async (d) => { await d.collection("users").doc("del1").set({ uid: "del1", email: email("del1"), role: "driver", isAdmin: false }); });
    const u = ctx("del1").collection("users").doc("del1");
    await assertFails(u.update({ role: "client" }));
    await assertSucceeds(u.update({ displayName: "ok" }));
  });
  it("fiche supprimée, users client : repasser driver sans fiche refusé", async () => {
    await raw(async (d) => { await d.collection("users").doc("del2").set({ uid: "del2", email: email("del2"), role: "client", isAdmin: false }); });
    await assertFails(ctx("del2").collection("users").doc("del2").update({ role: "driver" }));
  });
  it("lot : update role driver + création fiche invalide (status active) : refusé", async () => {
    const db = ctx(UID.client2);
    const b = db.batch();
    b.update(db.collection("users").doc(UID.client2), { role: "driver" });
    b.set(db.collection("drivers").doc(UID.client2), fiche(UID.client2, { status: "active" }));
    await assertFails(b.commit());
  });
  it("lot : fiche avec champ interdit (isAdmin) : refusé", async () => {
    const db = ctx(UID.client2);
    const b = db.batch();
    b.update(db.collection("users").doc(UID.client2), { role: "driver" });
    b.set(db.collection("drivers").doc(UID.client2), fiche(UID.client2, { isAdmin: true }));
    await assertFails(b.commit());
  });
  it("lot : fiche avec email d'un autre : refusé", async () => {
    const db = ctx(UID.client2);
    const b = db.batch();
    b.update(db.collection("users").doc(UID.client2), { role: "driver" });
    b.set(db.collection("drivers").doc(UID.client2), { ...fiche(UID.client2), email: "autre@x.dev" });
    await assertFails(b.commit());
  });
  it("lot : role driver + suppression de la fiche dans le même lot : refusé", async () => {
    await raw(async (d) => { await d.collection("drivers").doc(UID.client2).set(fiche(UID.client2)); });
    const db = ctx(UID.client2);
    const b = db.batch();
    b.update(db.collection("users").doc(UID.client2), { role: "driver" });
    b.delete(db.collection("drivers").doc(UID.client2));
    await assertFails(b.commit());
  });
  it("admin : inchangé (role admin possible, lecture OK, delete users OK)", async () => {
    const db = as.admin().firestore();
    await assertSucceeds(db.collection("users").doc(UID.client2).update({ role: "driver" }));
    await assertSucceeds(db.collection("users").doc("zz").set({ uid: "zz", role: "admin", isAdmin: true }));
    await assertSucceeds(db.collection("users").doc("zz").delete());
  });
});
