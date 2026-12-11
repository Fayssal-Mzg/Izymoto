// Lot 0.6 : règles Storage (émulateur demo-izymoto). Chemins et métadonnées reproduisent
// lib/firebase/drivers.ts (uploadDriverDocument / deleteDriverDocument) et
// lib/firebase/admin.ts (generateInvoicePDF). isAdmin lit users/{uid} dans Firestore.
import { readFileSync } from "node:fs";
import path from "node:path";
import "firebase/compat/storage";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { actors, PROJECT_ID, seed, UID } from "./helpers";

let env: RulesTestEnvironment;
let as: ReturnType<typeof actors>;

const read = (f: string) => readFileSync(path.resolve(process.cwd(), f), "utf8");

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: read("firestore.rules") },
    storage: { rules: read("storage.rules") },
  });
  as = actors(env);
});
afterAll(async () => {
  await env.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.clearStorage();
  await seed(env);
  await env.withSecurityRulesDisabled(async (ctx) => {
    const s = ctx.storage();
    await s.ref(`drivers/${UID.driver}/identityCard_1_cni.pdf`).put(pdf(), { contentType: "application/pdf" });
    await s.ref("factures/facture_bkClientOwn_1.pdf").put(pdf(), { contentType: "application/pdf" });
    await s.ref("autre/fichier.txt").put(pdf(), { contentType: "text/plain" });
  });
});

const pdf = (size = 1024) => new Uint8Array(size).fill(37);
const driverDoc = (uid: string, name = "drivingLicense_1760000000000_permis.pdf") => `drivers/${uid}/${name}`;
const ownDoc = driverDoc(UID.driver, "identityCard_1_cni.pdf");
const facture = "factures/facture_bkClientOwn_1.pdf";
const put = (ctx: any, p: string, data = pdf(), contentType = "application/pdf") =>
  ctx.storage().ref(p).put(data, { contentType });
const url = (ctx: any, p: string) => ctx.storage().ref(p).getDownloadURL();
const del = (ctx: any, p: string) => ctx.storage().ref(p).delete();

describe("drivers/{uid}/ — documents chauffeur (écriture serveur seulement, lot M3a)", () => {
  it("dépôt refusé à tous les clients : le chauffeur (validé ou en attente), un autre, l'admin, un anonyme", async () => {
    await assertFails(put(as.driver(), driverDoc(UID.driver)));
    await assertFails(put(as.driver(), driverDoc(UID.driver, "motoPhoto_1_moto.jpg"), pdf(), "image/jpeg"));
    await assertFails(put(as.driverPending(), driverDoc(UID.driverPending, "insurance_1_a.heic"), pdf(), "image/heic"));
    await assertFails(put(as.driver(), driverDoc(UID.driver2)));
    await assertFails(put(as.client(), driverDoc(UID.driver)));
    await assertFails(put(as.anonymous(), driverDoc(UID.driver)));
    await assertFails(put(as.admin(), driverDoc(UID.driver)));
  });

  it("un fichier existant ne peut être ni écrasé ni requalifié", async () => {
    await assertFails(put(as.driver(), ownDoc));
    await assertFails(put(as.admin(), ownDoc));
    await assertFails(as.driver().storage().ref(ownDoc).updateMetadata({ contentType: "text/html" }));
    await assertFails(as.admin().storage().ref(ownDoc).updateMetadata({ contentType: "text/html" }));
  });

  it("lecture : le chauffeur et l'admin seulement", async () => {
    await assertSucceeds(url(as.driver(), ownDoc));
    await assertSucceeds(url(as.admin(), ownDoc));
    await assertFails(url(as.driver2(), ownDoc));
    await assertFails(url(as.client(), ownDoc));
    await assertFails(url(as.anonymous(), ownDoc));
  });

  it("suppression : refusée au chauffeur (en attente ou validé), à un autre et au client ; l'admin garde la main", async () => {
    const pendingDoc = driverDoc(UID.driverPending, "rib_1_rib.pdf");
    await env.withSecurityRulesDisabled((ctx) => put(ctx, pendingDoc));
    await assertFails(del(as.driverPending(), pendingDoc));
    await assertFails(del(as.driver(), pendingDoc));
    await assertFails(del(as.driver(), ownDoc));
    await assertFails(del(as.driver2(), ownDoc));
    await assertFails(del(as.client(), ownDoc));
    await assertFails(del(as.anonymous(), ownDoc));
    await assertSucceeds(del(as.admin(), ownDoc));
  });
});

describe("driverUploads/ — dépôts temporaires du serveur", () => {
  const tmp = `driverUploads/${UID.driver}/9206b931-603d-4fc9-87b3-ef5db5c66179`;
  beforeEach(async () => {
    await env.withSecurityRulesDisabled((ctx) => put(ctx, tmp));
  });

  it("écriture, lecture et suppression refusées à tous les clients (le serveur passe par l'Admin SDK)", async () => {
    for (const who of [as.driver(), as.driverPending(), as.driver2(), as.client(), as.admin(), as.anonymous()]) {
      await assertFails(put(who, tmp.replace("9206", "aaaa")));
      await assertFails(url(who, tmp));
      await assertFails(del(who, tmp));
    }
  });
});

describe("factures/ — PDF du back-office", () => {
  it("l'admin génère, lit et supprime une facture", async () => {
    await assertSucceeds(put(as.admin(), "factures/facture_card_pi_3Abc_1760000000000.pdf"));
    // Comme admin.ts : blob jsPDF sans contentType explicite.
    const blob = new Blob([pdf()], { type: "application/pdf" });
    await assertSucceeds(Promise.resolve(as.admin().storage().ref("factures/facture_x_2.pdf").put(blob)));
    await assertSucceeds(url(as.admin(), facture));
    await assertSucceeds(del(as.admin(), facture));
  });

  it("refusé à tout autre acteur, y compris le client concerné", async () => {
    await assertFails(url(as.client(), facture));
    await assertFails(url(as.driver(), facture));
    await assertFails(url(as.anonymous(), facture));
    await assertFails(put(as.client(), "factures/facture_x_1.pdf"));
    await assertFails(del(as.client(), facture));
  });

  it("refusé à l'admin hors convention : autre type, trop gros, nom libre", async () => {
    await assertFails(put(as.admin(), "factures/facture_x_1.pdf", pdf(), "text/html"));
    await assertFails(put(as.admin(), "factures/facture_x_1.pdf", pdf(5 * 1024 * 1024 + 1)));
    await assertFails(put(as.admin(), "factures/index.html", pdf(), "application/pdf"));
  });
});

describe("tout le reste", () => {
  it("refusé à tous, admin compris", async () => {
    await assertFails(url(as.admin(), "autre/fichier.txt"));
    await assertFails(put(as.admin(), "public/x.pdf"));
    await assertFails(put(as.driver(), `drivers/${UID.driver}.pdf`));
    await assertFails(url(as.anonymous(), "autre/fichier.txt"));
  });
});
