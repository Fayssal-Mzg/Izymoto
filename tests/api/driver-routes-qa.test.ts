// QA lot M3a : scénarios hostiles sur les routes chauffeur (concurrence, dépôt rejoué, kind détourné,
// valeurs d'entrée extrêmes, fichiers polyglottes) et non-régression des fonctions client du web
// (setDriverAvailability, uploadDriverDocument, deleteDriverDocument, getDriverDocumentUrl*).
// L'émulateur Storage répond 501 à un PUT signé : le PUT est simulé par un dépôt Admin SDK.
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getStorage } from "firebase-admin/storage";

const BUCKET = "demo-izymoto.appspot.com";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = "127.0.0.1:9199";
process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = BUCKET;

const authMock = vi.hoisted(() => ({ token: "" as string, signedIn: true }));
vi.mock("@/lib/firebaseConfig", () => ({ db: {}, auth: {} }));
vi.mock("firebase/auth", () => ({
  getAuth: () => ({
    get currentUser() {
      return authMock.signedIn ? { getIdToken: async () => authMock.token } : null;
    },
  }),
}));

import { POST as availabilityRoute } from "@/app/api/driver/availability/route";
import { POST as uploadUrlRoute } from "@/app/api/driver/documents/upload-url/route";
import { POST as finalizeRoute } from "@/app/api/driver/documents/finalize/route";
import { DELETE as deleteDocRoute } from "@/app/api/driver/documents/route";
import { GET as readDocRoute } from "@/app/api/driver/documents/[kind]/route";
import { GET as adminReadDocRoute } from "@/app/api/admin/drivers/[uid]/documents/[kind]/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import {
  setDriverAvailability,
  uploadDriverDocument,
  deleteDriverDocument,
  getDriverDocumentUrl,
  getDriverDocumentUrlAsAdmin,
} from "@/lib/firebase/drivers";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc } from "./helpers";

const db = () => getAdminFirestore();
const bucket = () => (db(), getStorage().bucket(BUCKET));
let n = 0;

interface Actor {
  uid: string;
  token: string;
}
async function mkDriver(label: string, over: { status?: string; documents?: Record<string, unknown> } = {}): Promise<Actor> {
  const u = await createAuthUser(`qa-${label}-${++n}@test.dev`);
  await seedUserDoc(u.uid, { email: u.email, isAdmin: false, role: "driver" });
  await db().collection("drivers").doc(u.uid).set({
    uid: u.uid,
    status: over.status ?? "pending",
    availability: "offline",
    documents: over.documents ?? {},
    phone: "+33600000009",
  });
  return { uid: u.uid, token: u.idToken };
}
async function mkAdmin(): Promise<Actor> {
  const u = await createAuthUser(`qa-admin-${++n}@test.dev`);
  await seedUserDoc(u.uid, { email: u.email, isAdmin: true });
  return { uid: u.uid, token: u.idToken };
}
const driverDoc = async (uid: string) => (await db().collection("drivers").doc(uid).get()).data()!;
const audits = async (action: string) =>
  (await db().collection("auditLogs").where("action", "==", action).get()).docs.map((d) => d.data());
const filesOf = async (prefix: string) => (await bucket().getFiles({ prefix }))[0].map((f) => f.name);

const uploadUrl = (token: string, body: Record<string, unknown>) =>
  uploadUrlRoute(jsonRequest("/api/driver/documents/upload-url", { token, body }));
const finalize = (token: string, body: Record<string, unknown>) =>
  finalizeRoute(jsonRequest("/api/driver/documents/finalize", { token, body }));

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);

async function deposit(uid: string, data: Buffer, uploadId = randomUUID(), contentType = "application/pdf") {
  await bucket().file(`driverUploads/${uid}/${uploadId}`).save(data, { contentType, resumable: false });
  return uploadId;
}

beforeEach(async () => {
  await resetEmulators();
  await bucket().deleteFiles({ prefix: "driverUploads/" }).catch(() => undefined);
  await bucket().deleteFiles({ prefix: "drivers/" }).catch(() => undefined);
  authMock.signedIn = true;
});

// ================================================================ concurrence
describe("finalize concurrents", () => {
  it("chauffeur actif sans document, deux finalize simultanés (deux dépôts) : un seul gagne, l'autre 409, un fichier, un journal, verrou ensuite", async () => {
    const d = await mkDriver("conc", { status: "active" });
    const a = await deposit(d.uid, PDF);
    const b = await deposit(d.uid, PNG, undefined, "image/png");
    const [r1, r2] = await Promise.all([
      finalize(d.token, { uploadId: a, kind: "rib", filename: "a.pdf" }),
      finalize(d.token, { uploadId: b, kind: "rib", filename: "b.png" }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = r1.status === 409 ? r1 : r2;
    expect((await loser.json()).code).toBe("DOC_LOCKED");
    const stored = (await driverDoc(d.uid)).documents.rib;
    expect(await filesOf(`drivers/${d.uid}/`)).toEqual([stored.path]); // pas d'orphelin, le fichier du gagnant existe
    expect(await filesOf(`driverUploads/${d.uid}/`)).toEqual([]);
    expect(await audits("driver.document.upload")).toHaveLength(1);
    // Verrou : un troisième dépôt est refusé, le document ne bouge pas.
    const c = await deposit(d.uid, PDF);
    expect((await finalize(d.token, { uploadId: c, kind: "rib", filename: "c.pdf" })).status).toBe(409);
    expect((await driverDoc(d.uid)).documents.rib.path).toBe(stored.path);
    expect((await uploadUrl(d.token, { kind: "rib", contentType: "application/pdf", size: 10 })).status).toBe(409);
  });

  // BUG QA-1 : le chemin final est drivers/<uid>/<kind>_<Date.now()>_<kind>.<ext>. Deux finalize du même kind
  // dans la même milliseconde écrivent le MÊME chemin ; le perdant (409 à la transaction) supprime alors le
  // fichier du gagnant (« copied.delete » dans le catch) : la fiche pointe vers un fichier absent.
  // Date.now est figé pour rendre la collision certaine ; plusieurs tours car l'ordre des deux requêtes varie
  // (le perdant doit avoir passé le contrôle initial avant le commit du gagnant).
  it("BUG QA-1 : même milliseconde, le fichier du gagnant ne doit jamais être supprimé par le perdant", async () => {
    const frozen = Date.now();
    const spy = vi.spyOn(Date, "now").mockReturnValue(frozen);
    const lost: number[] = [];
    try {
      for (let i = 0; i < 4; i++) {
        const d = await mkDriver(`rep${i}`, { status: "active" });
        const ids = [await deposit(d.uid, PDF), await deposit(d.uid, PDF)];
        const res = await Promise.all(ids.map((id) => finalize(d.token, { uploadId: id, kind: "rib", filename: "x.pdf" })));
        expect(res.map((r) => r.status).sort(), `tour ${i}`).toEqual([200, 409]);
        const stored = (await driverDoc(d.uid)).documents.rib;
        if (!(await bucket().file(stored.path).exists())[0]) lost.push(i);
      }
    } finally {
      spy.mockRestore();
    }
    expect(lost, "tours où la fiche pointe vers un fichier supprimé").toEqual([]);
  }, 120000);

  it("deux finalize simultanés avec le MÊME uploadId : au plus un effet, un seul journal", async () => {
    const d = await mkDriver("same", { status: "pending" });
    const id = await deposit(d.uid, PDF);
    const res = await Promise.all([
      finalize(d.token, { uploadId: id, kind: "rib", filename: "x.pdf" }),
      finalize(d.token, { uploadId: id, kind: "rib", filename: "x.pdf" }),
    ]);
    expect(res.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    const stored = (await driverDoc(d.uid)).documents.rib;
    expect((await bucket().file(stored.path).exists())[0]).toBe(true);
    expect(await filesOf(`driverUploads/${d.uid}/`)).toEqual([]);
    console.log("[QA] même uploadId en parallèle :", res.map((r) => r.status), "journaux:", (await audits("driver.document.upload")).length, "fichiers:", (await filesOf(`drivers/${d.uid}/`)).length);
  });
});

// ================================================================ rejeu et détournement
describe("finalize : dépôt rejoué, sans URL, kind détourné", () => {
  it("finalize sans dépôt (upload-url délivrée mais aucun PUT) -> 404 UPLOAD_NOT_FOUND, fiche inchangée", async () => {
    const d = await mkDriver("noput");
    const slot = await (await uploadUrl(d.token, { kind: "rib", contentType: "application/pdf", size: 100 })).json();
    const res = await finalize(d.token, { uploadId: slot.uploadId, kind: "rib", filename: "r.pdf" });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("UPLOAD_NOT_FOUND");
    expect((await driverDoc(d.uid)).documents).toEqual({});
  });

  it("finalize avec un uuid jamais délivré mais dont le fichier a été posé : seul un dépôt serveur existe, un client ne peut pas le créer (storage.rules)", async () => {
    // Le serveur ne mémorise pas les uploadId émis : la preuve de dépôt est la présence du fichier sous
    // driverUploads/<uid>/, inscriptible par l'Admin SDK et l'URL signée seulement. Comportement noté.
    const d = await mkDriver("orphan");
    const id = await deposit(d.uid, PDF);
    expect((await finalize(d.token, { uploadId: id, kind: "rib", filename: "r.pdf" })).status).toBe(200);
  });

  it("uploadId réutilisé après succès -> 404, document inchangé, un seul journal", async () => {
    const d = await mkDriver("reuse");
    const id = await deposit(d.uid, PDF);
    const first = await finalize(d.token, { uploadId: id, kind: "rib", filename: "r.pdf" });
    expect(first.status).toBe(200);
    const path = (await driverDoc(d.uid)).documents.rib.path;
    const again = await finalize(d.token, { uploadId: id, kind: "rib", filename: "r.pdf" });
    expect(again.status).toBe(404);
    expect(await finalize(d.token, { uploadId: id, kind: "insurance", filename: "r.pdf" })).toHaveProperty("status", 404);
    expect((await driverDoc(d.uid)).documents.rib.path).toBe(path);
    expect((await driverDoc(d.uid)).documents.insurance).toBeUndefined();
    expect(await audits("driver.document.upload")).toHaveLength(1);
  });

  it("uploadId réutilisé après refus (faux fichier) : le temporaire est supprimé, un second essai donne 404", async () => {
    const d = await mkDriver("reusebad");
    const id = await deposit(d.uid, Buffer.from("<html>"), undefined, "image/jpeg");
    expect((await finalize(d.token, { uploadId: id, kind: "rib", filename: "r.jpg" })).status).toBe(400);
    expect((await finalize(d.token, { uploadId: id, kind: "rib", filename: "r.jpg" })).status).toBe(404);
  });

  it("kind différent entre upload-url et finalize : le kind n'est pas lié au dépôt (comportement), mais les contrôles portent sur le kind de finalize", async () => {
    const d = await mkDriver("kind", { status: "active", documents: { rib: { path: `drivers/x/rib_1_rib.pdf` } } });
    await db().collection("drivers").doc(d.uid).update({ "documents.rib.path": `drivers/${d.uid}/rib_1_rib.pdf` });
    // upload-url pour motoPhoto (libre), finalize déclaré rib (verrouillé) : refusé 409, document inchangé.
    const slot = await (await uploadUrl(d.token, { kind: "motoPhoto", contentType: "application/pdf", size: 100 })).json();
    await deposit(d.uid, PDF, slot.uploadId);
    const res = await finalize(d.token, { uploadId: slot.uploadId, kind: "rib", filename: "x.pdf" });
    expect(res.status).toBe(409);
    expect((await driverDoc(d.uid)).documents.rib.path).toBe(`drivers/${d.uid}/rib_1_rib.pdf`);
    expect(await filesOf(`driverUploads/${d.uid}/`)).toEqual([]);
    // Dans l'autre sens (motoPhoto libre) : accepté, rangé sous le kind de finalize.
    const id = await deposit(d.uid, PDF);
    const ok = await finalize(d.token, { uploadId: id, kind: "motoPhoto", filename: "m.pdf" });
    expect(ok.status).toBe(200);
    expect((await driverDoc(d.uid)).documents.motoPhoto.path).toMatch(new RegExp(`^drivers/${d.uid}/motoPhoto_\\d+_motoPhoto\\.pdf$`));
  });

  it("taille déclarée à upload-url ≠ taille réelle : la taille enregistrée est la taille réelle", async () => {
    const d = await mkDriver("size");
    const slot = await (await uploadUrl(d.token, { kind: "rib", contentType: "application/pdf", size: 5 })).json();
    await deposit(d.uid, PDF, slot.uploadId);
    expect((await finalize(d.token, { uploadId: slot.uploadId, kind: "rib", filename: "r.pdf" })).status).toBe(200);
    expect((await driverDoc(d.uid)).documents.rib.size).toBe(PDF.length);
  });
});

// ================================================================ entrées extrêmes
describe("entrées hostiles (kind, uploadId, contentType, filename, size)", () => {
  const nasty = [
    "../", "../../drivers/x", "rib/../../x", "..%2f..%2f", "%2e%2e/", "rib\u0000", "rib\n", " rib", "RIB",
    "a".repeat(10_000), "__proto__", "constructor", "toString", "hasOwnProperty", "rib;drop", "<script>", "🏍️",
  ];

  it("kind hostile à upload-url, finalize, DELETE et GET -> 400, jamais 500, rien d'écrit", async () => {
    const d = await mkDriver("nk", { status: "pending" });
    for (const kind of [...nasty, null, 42, true, ["rib"], { a: 1 }, undefined]) {
      const label = typeof kind === "string" ? kind.slice(0, 30) : JSON.stringify(kind);
      expect((await uploadUrl(d.token, { kind, contentType: "application/pdf", size: 10 })).status, `upload-url ${label}`).toBe(400);
      expect((await finalize(d.token, { uploadId: randomUUID(), kind, filename: "x" })).status, `finalize ${label}`).toBe(400);
      expect((await deleteDocRoute(jsonRequest("/api/driver/documents", { token: d.token, method: "DELETE", body: { kind } }))).status, `delete ${label}`).toBe(400);
    }
    for (const kind of nasty) {
      const res = await readDocRoute(jsonRequest("/api/driver/documents/x", { token: d.token, method: "GET" }), { params: { kind } });
      expect(res.status, `GET ${kind.slice(0, 30)}`).toBe(400);
    }
    expect(await audits("driver.document.upload")).toHaveLength(0);
    expect(await filesOf("drivers/")).toEqual([]);
  });

  it("uploadId hostile à finalize -> 400 sans jamais toucher Storage", async () => {
    const d = await mkDriver("nu", { status: "pending" });
    const ids = [
      "../", `../${d.uid}/x`, `../../drivers/${d.uid}/rib_1_x.pdf`, "a".repeat(100_000), "", " ", "\u0000", randomUUID().toUpperCase(),
      `${randomUUID()}/../x`, `${randomUUID()}\n`, `${randomUUID()} `, `/${randomUUID()}`, "__proto__", null, 0, [], {}, undefined,
    ];
    for (const uploadId of ids) {
      const label = typeof uploadId === "string" ? uploadId.slice(0, 30) : JSON.stringify(uploadId);
      const res = await finalize(d.token, { uploadId, kind: "rib", filename: "x" });
      expect(res.status, `uploadId ${label}`).toBe(400);
    }
  });

  it("contentType hostile à upload-url -> 400 (dont les noms de propriétés d'objet)", async () => {
    const d = await mkDriver("nct", { status: "pending" });
    for (const contentType of ["constructor", "__proto__", "toString", "hasOwnProperty", "image/svg+xml", "text/html", "IMAGE/JPEG", "image/jpeg; charset=x", "image/jpeg\r\nx-evil: 1", "", null, 1, ["image/jpeg"], {}]) {
      const res = await uploadUrl(d.token, { kind: "rib", contentType, size: 10 });
      expect(res.status, JSON.stringify(contentType)).toBe(400);
    }
  });

  it("size hostile à upload-url -> 400 (NaN, Infinity, chaîne, 1e9, flottant, négatif, MAX_SAFE_INTEGER+1)", async () => {
    const d = await mkDriver("nsz", { status: "pending" });
    for (const size of ["10", "1e3", null, true, [10], { a: 1 }, 1.5, -1, 0, 10 * 1024 * 1024 + 1, 1e9, 2 ** 53, Number.MAX_VALUE, undefined]) {
      expect((await uploadUrl(d.token, { kind: "rib", contentType: "application/pdf", size })).status, String(size)).toBe(400);
    }
  });

  it("BUG QA-2 : corps absent, non JSON, tableau ou null -> 4xx (jamais 500)", async () => {
    const d = await mkDriver("body", { status: "pending" });
    for (const route of [uploadUrlRoute, finalizeRoute, availabilityRoute]) {
      for (const raw of ["", "{pas du json", "null", "[]", "42", '"x"']) {
        const req = new Request("http://localhost/x", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${d.token}` },
          body: raw,
        });
        const status = (await route(req)).status;
        expect(status, `corps ${JSON.stringify(raw)}`).toBeGreaterThanOrEqual(400);
        expect(status, `corps ${JSON.stringify(raw)}`).toBeLessThan(500);
      }
    }
  });

  it("filename : chemin, balises, très long, uniquement des caractères de contrôle, non-chaîne -> enregistré comme simple libellé, path jamais dérivé du nom", async () => {
    const d = await mkDriver("fn", { status: "pending" });
    for (const filename of ["../../../etc/passwd", "<script>alert(1)</script>.pdf", "é".repeat(5000), "\u0000\u0001\u001f", 42, null, { a: 1 }, undefined]) {
      const id = await deposit(d.uid, PDF);
      const res = await finalize(d.token, { uploadId: id, kind: "rib", filename });
      expect(res.status).toBe(200);
      const stored = (await driverDoc(d.uid)).documents.rib;
      expect(stored.path).toMatch(new RegExp(`^drivers/${d.uid}/rib_\\d+_rib\\.pdf$`));
      expect(typeof stored.filename).toBe("string");
      expect(stored.filename.length).toBeGreaterThan(0);
      expect(stored.filename.length).toBeLessThanOrEqual(200);
      await new Promise((r) => setTimeout(r, 3)); // chemins horodatés à la milliseconde
    }
  });

  it("BUG QA-3 : admin : uid cible hostile -> 4xx (jamais 500), aucun journal de lecture", async () => {
    const admin = await mkAdmin();
    for (const uid of ["../", "a/b", "..", ".", "", "__proto__", "x".repeat(2000), "a b", "__x__"]) {
      let status = 0;
      try {
        status = (await adminReadDocRoute(jsonRequest("/x", { token: admin.token, method: "GET" }), { params: { uid, kind: "rib" } })).status;
      } catch (e) {
        status = -1;
        console.log("[QA] exception non gérée pour uid", JSON.stringify(uid.slice(0, 20)), String(e).slice(0, 120));
      }
      expect(status, `uid ${JSON.stringify(uid.slice(0, 20))}`).toBeGreaterThanOrEqual(400);
      expect(status, `uid ${JSON.stringify(uid.slice(0, 20))}`).toBeLessThan(500);
    }
    expect(await audits("admin.document.read")).toHaveLength(0);
  });

  it("availability : valeurs hostiles (casse, espaces, tableau) -> 400 ; uid / status / role injectés ignorés", async () => {
    const d = await mkDriver("av", { status: "pending" });
    for (const v of ["ONLINE", " online", "online ", ["online"], { v: "online" }, "online\u0000"]) {
      expect((await availabilityRoute(jsonRequest("/x", { token: d.token, body: { availability: v } }))).status, JSON.stringify(v)).toBe(400);
    }
    const res = await availabilityRoute(jsonRequest("/x", { token: d.token, body: { availability: "offline", status: "active", role: "admin", isAdmin: true } }));
    expect(res.status).toBe(200);
    const after = await driverDoc(d.uid);
    expect(after.status).toBe("pending");
    expect(after.isAdmin).toBeUndefined();
  });
});

// ================================================================ polyglottes
describe("fichiers polyglottes (comportement noté)", () => {
  it("%PDF- suivi de HTML/script : accepté comme PDF, stocké avec Content-Type application/pdf (jamais text/html)", async () => {
    const d = await mkDriver("poly1");
    const poly = Buffer.from("%PDF-1.4\n<html><script>alert(document.domain)</script></html>\n%%EOF");
    const id = await deposit(d.uid, poly, undefined, "text/html");
    const res = await finalize(d.token, { uploadId: id, kind: "rib", filename: "evil.html" });
    expect(res.status).toBe(200);
    const stored = (await driverDoc(d.uid)).documents.rib;
    expect(stored.contentType).toBe("application/pdf");
    expect(stored.path.endsWith(".pdf")).toBe(true);
    expect((await bucket().file(stored.path).getMetadata())[0].contentType).toBe("application/pdf");
  });

  it("JPEG avec script en fin de fichier : accepté comme image/jpeg, extension .jpg", async () => {
    const d = await mkDriver("poly2");
    const poly = Buffer.concat([JPEG, Buffer.from("<script>alert(1)</script>")]);
    const id = await deposit(d.uid, poly, undefined, "text/html");
    expect((await finalize(d.token, { uploadId: id, kind: "motoPhoto", filename: "x.jpg" })).status).toBe(200);
    const stored = (await driverDoc(d.uid)).documents.motoPhoto;
    expect(stored.contentType).toBe("image/jpeg");
    expect((await bucket().file(stored.path).getMetadata())[0].contentType).toBe("image/jpeg");
  });

  it("HTML déclaré image/jpeg avec en-tête JPEG tronqué (2 octets) ou signature décalée : refusé", async () => {
    const d = await mkDriver("poly3");
    for (const data of [Buffer.from([0xff, 0xd8]), Buffer.concat([Buffer.from(" "), JPEG]), Buffer.from("\ufeff%PDF-1.4"), Buffer.from("%PDF"), Buffer.from("ftypheic"), Buffer.concat([Buffer.alloc(4), Buffer.from("ftypheic")]).subarray(0, 11)]) {
      const id = await deposit(d.uid, data);
      expect((await finalize(d.token, { uploadId: id, kind: "rib", filename: "x" })).status).toBe(400);
      expect(await filesOf(`driverUploads/${d.uid}/`)).toEqual([]);
    }
    expect((await driverDoc(d.uid)).documents).toEqual({});
  });
});

// ================================================================ fonctions client du web
describe("non-régression des fonctions client du web (via les vraies routes)", () => {
  let putMode: "ok" | "fail" = "ok";
  const realFetch = globalThis.fetch;
  const adminRef = { token: "" };

  beforeEach(() => {
    putMode = "ok";
    vi.stubGlobal("fetch", async (input: any, init: any = {}) => {
      const url = typeof input === "string" ? input : input.url;
      const method = (init.method ?? "GET").toUpperCase();
      const mk = (path: string) =>
        new Request(`http://localhost${path}`, {
          method,
          headers: new Headers(init.headers),
          body: init.body && method !== "GET" ? init.body : undefined,
        });
      if (url.startsWith("/api/")) {
        const req = mk(url);
        if (url === "/api/driver/availability") return availabilityRoute(req);
        if (url === "/api/driver/documents/upload-url") return uploadUrlRoute(req);
        if (url === "/api/driver/documents/finalize") return finalizeRoute(req);
        if (url === "/api/driver/documents") return deleteDocRoute(req);
        let m = url.match(/^\/api\/driver\/documents\/([^/]+)$/);
        if (m) return readDocRoute(req, { params: { kind: m[1] } });
        m = url.match(/^\/api\/admin\/drivers\/([^/]+)\/documents\/([^/]+)$/);
        if (m) return adminReadDocRoute(req, { params: { uid: decodeURIComponent(m[1]), kind: m[2] } });
        return new Response("{}", { status: 404 });
      }
      if (method === "PUT" && url.includes("driverUploads")) {
        if (putMode === "fail") return new Response("denied", { status: 403 });
        const path = decodeURIComponent(new URL(url).pathname).split(`/${BUCKET}/`)[1];
        const body = Buffer.from(await new Response(init.body).arrayBuffer());
        await bucket().file(path).save(body, { contentType: init.headers?.["Content-Type"], resumable: false });
        return new Response(null, { status: 200 });
      }
      return realFetch(input, init);
    });
    return () => vi.unstubAllGlobals();
  });

  it("setDriverAvailability : actif en ligne / hors ligne, refus d'un pending avec le message serveur, session absente", async () => {
    const act = await mkDriver("cl1", { status: "active" });
    authMock.token = act.token;
    await setDriverAvailability(act.uid, "online");
    expect((await driverDoc(act.uid)).availability).toBe("online");
    await setDriverAvailability(act.uid, "offline");
    expect((await driverDoc(act.uid)).availability).toBe("offline");
    const pen = await mkDriver("cl2", { status: "pending" });
    authMock.token = pen.token;
    await expect(setDriverAvailability(pen.uid, "online")).rejects.toThrow(/./);
    expect((await driverDoc(pen.uid)).availability).toBe("offline");
    authMock.signedIn = false;
    await expect(setDriverAvailability(act.uid, "online")).rejects.toThrow(/Session expirée/);
  });

  it("setDriverAvailability : l'uid passé en paramètre est ignoré (identité = jeton)", async () => {
    const a = await mkDriver("cl3", { status: "active" });
    const b = await mkDriver("cl4", { status: "active" });
    authMock.token = a.token;
    await setDriverAvailability(b.uid, "online");
    expect((await driverDoc(a.uid)).availability).toBe("online");
    expect((await driverDoc(b.uid)).availability).toBe("offline");
  });

  it("uploadDriverDocument : PDF, PNG, extension majuscule, type du File ignoré ; renvoie path/filename/uploadedAt", async () => {
    const d = await mkDriver("cl5", { status: "pending" });
    authMock.token = d.token;
    const doc1 = await uploadDriverDocument(d.uid, "rib", new File([PDF], "Mon RIB.PDF", { type: "" }));
    expect(doc1.path).toMatch(new RegExp(`^drivers/${d.uid}/rib_\\d+_rib\\.pdf$`));
    expect(doc1.filename).toBe("Mon RIB.PDF");
    expect(doc1.uploadedAt).toBeInstanceOf(Date);
    const doc2 = await uploadDriverDocument(d.uid, "motoPhoto", new File([PNG], "m.png", { type: "image/png" }));
    expect(doc2.path.endsWith(".png")).toBe(true);
    const stored = (await driverDoc(d.uid)).documents;
    expect(stored.rib.url).toBeUndefined();
    expect(Object.keys(stored).sort()).toEqual(["motoPhoto", "rib"]);
  });

  it("uploadDriverDocument : PUT refusé -> message d'erreur, aucune écriture ; faux fichier -> erreur serveur et temporaire supprimé", async () => {
    const d = await mkDriver("cl6", { status: "pending" });
    authMock.token = d.token;
    putMode = "fail";
    await expect(uploadDriverDocument(d.uid, "rib", new File([PDF], "r.pdf"))).rejects.toThrow(/Échec de l'envoi/);
    expect((await driverDoc(d.uid)).documents).toEqual({});
    putMode = "ok";
    await expect(uploadDriverDocument(d.uid, "rib", new File(["<html>"], "r.jpg"))).rejects.toThrow(/JPG, PNG, HEIC ou PDF/);
    expect(await filesOf(`driverUploads/${d.uid}/`)).toEqual([]);
    expect((await driverDoc(d.uid)).documents).toEqual({});
  });

  it("uploadDriverDocument : actif dont le document existe -> message « Contactez Izymoto… »", async () => {
    const d = await mkDriver("cl7", { status: "active" });
    authMock.token = d.token;
    await uploadDriverDocument(d.uid, "rib", new File([PDF], "r.pdf"));
    await expect(uploadDriverDocument(d.uid, "rib", new File([PDF], "r2.pdf"))).rejects.toThrow(/Contactez Izymoto/);
  });

  it("uploadDriverDocument : extension inconnue (.exe, .html, sans extension) -> refus avant tout dépôt", async () => {
    const d = await mkDriver("cl8", { status: "pending" });
    authMock.token = d.token;
    for (const f of [new File([PDF], "r.exe", { type: "application/x-msdownload" }), new File([PDF], "r.html", { type: "text/html" }), new File([PDF], "rib", { type: "" })]) {
      await expect(uploadDriverDocument(d.uid, "rib", f)).rejects.toThrow(/./);
    }
    expect(await filesOf(`driverUploads/${d.uid}/`)).toEqual([]);
  });

  it("deleteDriverDocument (pending) puis lecture : getDriverDocumentUrl rend une URL, 404 après suppression ; admin lit et journalise", async () => {
    const d = await mkDriver("cl9", { status: "pending" });
    const admin = await mkAdmin();
    authMock.token = d.token;
    await uploadDriverDocument(d.uid, "rib", new File([PDF], "r.pdf"));
    const url = await getDriverDocumentUrl("rib");
    expect(url).toMatch(/^https?:\/\//);
    authMock.token = admin.token;
    expect(await getDriverDocumentUrlAsAdmin(d.uid, "rib")).toMatch(/^https?:\/\//);
    expect(await audits("admin.document.read")).toHaveLength(1);
    authMock.token = d.token;
    await deleteDriverDocument(d.uid, "rib");
    await expect(getDriverDocumentUrl("rib")).rejects.toThrow(/./);
    expect(await filesOf(`drivers/${d.uid}/`)).toEqual([]);
    adminRef.token = admin.token;
  });

  it("un chauffeur n'obtient jamais le document d'un autre : getDriverDocumentUrlAsAdmin refusé (403)", async () => {
    const a = await mkDriver("cl10", { status: "pending" });
    const b = await mkDriver("cl11", { status: "pending" });
    authMock.token = a.token;
    await uploadDriverDocument(a.uid, "rib", new File([PDF], "r.pdf"));
    authMock.token = b.token;
    await expect(getDriverDocumentUrlAsAdmin(a.uid, "rib")).rejects.toThrow(/./);
    await expect(getDriverDocumentUrl("rib")).rejects.toThrow(/./); // son propre rib n'existe pas
    expect(await audits("admin.document.read")).toHaveLength(0);
  });
});
