// Lot « refus de candidature -> client » (D-031) : forme exacte des lots écrits par
// rejectDriver / reinstateDriver (lib/firebase/drivers.ts).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

type Db = ReturnType<ReturnType<typeof as.admin>["firestore"]>;

function rejectBatch(db: Db, uid: string) {
  const b = db.batch();
  b.update(db.collection("drivers").doc(uid), {
    status: "rejected",
    rejectedAt: new Date(),
    rejectionReason: "Dossier incomplet",
    availability: "offline",
    updatedAt: ts(),
  });
  b.set(db.collection("users").doc(uid), { role: "client", updatedAt: ts() }, { merge: true });
  return b;
}

function reinstateBatch(db: Db, uid: string) {
  const b = db.batch();
  b.update(db.collection("drivers").doc(uid), { status: "active", rejectionReason: "", updatedAt: ts() });
  b.set(db.collection("users").doc(uid), { role: "driver", updatedAt: ts() }, { merge: true });
  return b;
}

async function readField(coll: string, uid: string, field: string): Promise<unknown> {
  let value: unknown;
  await env.withSecurityRulesDisabled(async (ctx) => {
    value = (await ctx.firestore().collection(coll).doc(uid).get()).get(field);
  });
  return value;
}
const readRole = (uid: string) => readField("users", uid, "role");
const readStatus = (uid: string) => readField("drivers", uid, "status");

describe("refus par l'admin", () => {
  it("fiche rejected + role client dans le même lot", async () => {
    await assertSucceeds(rejectBatch(as.admin().firestore(), UID.driverPending).commit());
    expect(await readStatus(UID.driverPending)).toBe("rejected");
    expect(await readRole(UID.driverPending)).toBe("client");
  });

  it("réactivation : active + role driver", async () => {
    const db = as.admin().firestore();
    await assertSucceeds(rejectBatch(db, UID.driverPending).commit());
    await assertSucceeds(reinstateBatch(db, UID.driverPending).commit());
    expect(await readStatus(UID.driverPending)).toBe("active");
    expect(await readRole(UID.driverPending)).toBe("driver");
  });
});

describe("non-admin", () => {
  it("un chauffeur ne peut pas se refuser ni se réactiver lui-même", async () => {
    const db = as.driverPending().firestore();
    await assertFails(rejectBatch(db, UID.driverPending).commit());
    expect(await readStatus(UID.driverPending)).toBe("pending");
  });

  it("un chauffeur refusé ne peut pas se réactiver (fiche + role driver)", async () => {
    await assertSucceeds(rejectBatch(as.admin().firestore(), UID.driverPending).commit());
    await assertFails(reinstateBatch(as.driverPending().firestore(), UID.driverPending).commit());
    expect(await readStatus(UID.driverPending)).toBe("rejected");
    expect(await readRole(UID.driverPending)).toBe("client");
  });

  it("un client ou un autre chauffeur ne peut pas refuser autrui", async () => {
    await assertFails(rejectBatch(as.client().firestore(), UID.driverPending).commit());
    await assertFails(rejectBatch(as.driver().firestore(), UID.driverPending).commit());
    expect(await readStatus(UID.driverPending)).toBe("pending");
    expect(await readRole(UID.driverPending)).toBe("driver");
  });
});

describe("garde-fou côté code", () => {
  it("un profil admin n'est pas rétrogradé : le code n'écrit pas users (fiche seule)", async () => {
    // rejectDriver n'ajoute l'écriture users que si role === 'driver' et isAdmin !== true.
    const src = await import("node:fs").then((fs) => fs.readFileSync("lib/firebase/drivers.ts", "utf8"));
    expect(src).toMatch(/u\.role === "driver" && u\.isAdmin !== true/);
    expect(src).toMatch(/u\.role === "client" && u\.isAdmin !== true/);
  });
});
