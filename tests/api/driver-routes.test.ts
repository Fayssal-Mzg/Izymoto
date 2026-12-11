// Lot M3a (SENSIBLE) : routes serveur chauffeur (D-021). Couvre : /api/driver/availability,
// /api/driver/documents/{upload-url, finalize, [kind], DELETE} et /api/admin/drivers/[uid]/documents/[kind].
// Émulateurs Firestore + Auth + Storage (demo-izymoto). L'émulateur Storage répond 501 à un PUT sur
// URL signée : l'URL est vérifiée dans sa forme (en-têtes signés, durée) et le dépôt temporaire est fait
// par l'Admin SDK ; le PUT signé reste à valider sur staging.
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

const STORAGE_HOST = "127.0.0.1:9199";
const BUCKET = "demo-izymoto.appspot.com";
process.env.FIREBASE_STORAGE_EMULATOR_HOST = STORAGE_HOST;
process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = BUCKET;

const stripeMock = vi.hoisted(() => ({
  paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn() },
  webhooks: { constructEvent: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
vi.mock("@/lib/emails/reviewRequestEmail", () => ({ sendReviewRequestEmail: vi.fn() }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: vi.fn().mockResolvedValue({ data: { id: "email_test" }, error: null }) };
  },
}));
const sendPushMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/push/send", () => ({ sendPush: sendPushMock }));

import { POST as availabilityRoute } from "@/app/api/driver/availability/route";
import { POST as uploadUrlRoute } from "@/app/api/driver/documents/upload-url/route";
import { POST as finalizeRoute } from "@/app/api/driver/documents/finalize/route";
import { DELETE as deleteDocRoute } from "@/app/api/driver/documents/route";
import { GET as readDocRoute } from "@/app/api/driver/documents/[kind]/route";
import { GET as adminReadDocRoute } from "@/app/api/admin/drivers/[uid]/documents/[kind]/route";
import { POST as ridesRoute } from "@/app/api/rides/[action]/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { refreshRidePool } from "@/lib/rides/pool";
import { notifyRideAvailable } from "@/lib/push/events";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc } from "./helpers";

const db = () => getAdminFirestore();
const bucket = () => (db(), getStorage().bucket(BUCKET)); // db() initialise l'application Admin
let n = 0;
const uniqueEmail = (p: string) => `${p}-${++n}@test.dev`;

interface Actor {
  uid: string;
  token: string;
}

async function mkDriver(
  label: string,
  over: { status?: string; availability?: string; documents?: Record<string, unknown>; noDoc?: boolean } = {}
): Promise<Actor> {
  const u = await createAuthUser(uniqueEmail(label));
  await seedUserDoc(u.uid, { email: u.email, isAdmin: false, role: "driver" });
  if (!over.noDoc) {
    await db().collection("drivers").doc(u.uid).set({
      uid: u.uid,
      status: over.status ?? "pending",
      availability: over.availability ?? "offline",
      documents: over.documents ?? {},
      phone: "+33600000009",
    });
  }
  return { uid: u.uid, token: u.idToken };
}

async function mkAdmin(): Promise<Actor> {
  const u = await createAuthUser(uniqueEmail("admin"));
  await seedUserDoc(u.uid, { email: u.email, isAdmin: true });
  return { uid: u.uid, token: u.idToken };
}

const driverDoc = async (uid: string) => (await db().collection("drivers").doc(uid).get()).data()!;
const audits = async (action: string) =>
  (await db().collection("auditLogs").where("action", "==", action).get()).docs.map((d) => d.data());

const availability = (token: string | undefined, body: Record<string, unknown>) =>
  availabilityRoute(jsonRequest("/api/driver/availability", { token, body }));
const uploadUrl = (token: string | undefined, body: Record<string, unknown>) =>
  uploadUrlRoute(jsonRequest("/api/driver/documents/upload-url", { token, body }));
const finalize = (token: string | undefined, body: Record<string, unknown>) =>
  finalizeRoute(jsonRequest("/api/driver/documents/finalize", { token, body }));
const deleteDoc = (token: string | undefined, body: Record<string, unknown>) =>
  deleteDocRoute(jsonRequest("/api/driver/documents", { token, method: "DELETE", body }));
const readDoc = (token: string | undefined, kind: string) =>
  readDocRoute(jsonRequest(`/api/driver/documents/${kind}`, { token, method: "GET" }), { params: { kind } });
const adminReadDoc = (token: string | undefined, uid: string, kind: string) =>
  adminReadDocRoute(jsonRequest(`/api/admin/drivers/${uid}/documents/${kind}`, { token, method: "GET" }), {
    params: { uid, kind },
  });

// Contenus de test (premiers octets réels de chaque format).
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF");
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(200, 1)]);
const HTML = Buffer.from("<html><script>alert(document.cookie)</script></html>");
const EXE = Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00]), Buffer.alloc(200, 1)]);

// Dépose un fichier temporaire comme le ferait le PUT signé (l'émulateur ne le gère pas).
async function deposit(uid: string, data: Buffer, uploadId = randomUUID(), contentType = "image/jpeg") {
  await bucket().file(`driverUploads/${uid}/${uploadId}`).save(data, { contentType, resumable: false });
  return uploadId;
}
const exists = async (path: string) => (await bucket().file(path).exists())[0];

beforeEach(async () => {
  await resetEmulators();
  await bucket().deleteFiles({ prefix: "driverUploads/" }).catch(() => undefined);
  await bucket().deleteFiles({ prefix: "drivers/" }).catch(() => undefined);
  sendPushMock.mockReset();
  sendPushMock.mockResolvedValue({ attempted: 1, accepted: 1, removed: 0, failed: false, responded: true });
});

// ================================================================ 1. disponibilité
describe("/api/driver/availability", () => {
  it("sans jeton -> 401 ; sans fiche -> 404 NO_DRIVER ; valeur invalide -> 400", async () => {
    expect((await availability(undefined, { availability: "online" })).status).toBe(401);
    const none = await mkDriver("none", { noDoc: true });
    const res = await availability(none.token, { availability: "online" });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("NO_DRIVER");
    const d = await mkDriver("inv", { status: "active" });
    for (const v of ["busy", "", null, true, 1, undefined]) {
      expect((await availability(d.token, { availability: v })).status, String(v)).toBe(400);
    }
    expect((await availability(d.token, {})).status).toBe(400);
    expect((await driverDoc(d.uid)).availability).toBe("offline");
    expect(await audits("driver.availability")).toHaveLength(0);
  });

  it("online refusé (403 DRIVER_NOT_ACTIVE) pour pending, suspended et rejected, rien n'est écrit", async () => {
    for (const status of ["pending", "suspended", "rejected"]) {
      const d = await mkDriver(status, { status });
      const res = await availability(d.token, { availability: "online" });
      expect(res.status, status).toBe(403);
      expect((await res.json()).code).toBe("DRIVER_NOT_ACTIVE");
      expect((await driverDoc(d.uid)).availability).toBe("offline");
    }
    expect(await audits("driver.availability")).toHaveLength(0);
  });

  it("active : online puis offline, une entrée de journal par changement, aucune si la valeur ne change pas", async () => {
    const d = await mkDriver("act", { status: "active" });
    expect((await availability(d.token, { availability: "online" })).status).toBe(200);
    expect((await driverDoc(d.uid)).availability).toBe("online");
    expect((await availability(d.token, { availability: "online" })).status).toBe(200); // inchangé
    expect(await audits("driver.availability")).toHaveLength(1);
    const res = await availability(d.token, { availability: "offline" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ availability: "offline" });
    expect((await availability(d.token, { availability: "offline" })).status).toBe(200);
    const log = await audits("driver.availability");
    expect(log).toHaveLength(2);
    expect(log.map((l) => l.details).sort((a, b) => a.to.localeCompare(b.to))).toEqual([
      { from: "online", to: "offline" },
      { from: "offline", to: "online" },
    ]);
    expect(log[0]).toMatchObject({ actorUid: d.uid, actorRole: "driver" });
    expect(log[0].at).toBeTruthy();
  });

  it("offline accepté même pour une fiche suspendue (état incohérent corrigé)", async () => {
    const d = await mkDriver("susp", { status: "suspended", availability: "online" });
    expect((await availability(d.token, { availability: "offline" })).status).toBe(200);
    expect((await driverDoc(d.uid)).availability).toBe("offline");
  });

  it("l'identité vient du jeton : un uid dans le corps est ignoré", async () => {
    const a = await mkDriver("a", { status: "active" });
    const b = await mkDriver("b", { status: "active" });
    expect((await availability(a.token, { availability: "online", uid: b.uid, driverId: b.uid })).status).toBe(200);
    expect((await driverDoc(a.uid)).availability).toBe("online");
    expect((await driverDoc(b.uid)).availability).toBe("offline");
  });

  describe("course en cours et notifications", () => {
    const RIDE_AT = new Date(Date.now() + 10 * 86400000);
    const seedRide = async (id: string) => {
      await db().collection("bookings").doc(id).set({
        userId: "passager-1",
        status: "awaiting_driver",
        paymentStatus: "authorized",
        prix: 80,
        distance: 20,
        duree: 35,
        reservationId: `CMD-${id}`,
        prioriteReservation: false,
        reservationDate: Timestamp.fromDate(RIDE_AT),
        createdAt: Timestamp.now(),
        name: "Jean Dupont",
        phone: "+33612345678",
        depart: "10 Rue de Rivoli, 75001 Paris",
        arrivee: "Aéroport d'Orly, 94390 Orly",
      });
      await refreshRidePool(id);
    };
    const ride = (action: string, token: string, bookingId: string) =>
      ridesRoute(jsonRequest(`/api/rides/${action}`, { token, body: { bookingId } }), { params: { action } });

    it("hors service avec une course assignée : la course peut être démarrée puis terminée", async () => {
      const d = await mkDriver("ride", { status: "active", availability: "online" });
      await seedRide("b1");
      expect((await ride("accept", d.token, "b1")).status).toBe(200);
      expect((await availability(d.token, { availability: "offline" })).status).toBe(200);
      expect((await ride("start", d.token, "b1")).status).toBe(200);
      expect((await ride("complete", d.token, "b1")).status).toBe(200);
      expect((await db().collection("bookings").doc("b1").get()).data()!.status).toBe("completed_by_driver");
    });

    it("après le passage hors service, notifyRideAvailable ne cible plus ce chauffeur", async () => {
      const off = await mkDriver("off", { status: "active", availability: "online" });
      const on = await mkDriver("on", { status: "active", availability: "online" });
      await availability(off.token, { availability: "offline" });
      await seedRide("b2");
      await notifyRideAvailable("b2");
      expect(sendPushMock).toHaveBeenCalledTimes(1);
      const uids = sendPushMock.mock.calls[0][0] as string[];
      expect(uids).toContain(on.uid);
      expect(uids).not.toContain(off.uid);
    });
  });
});

// ================================================================ 2. URL de dépôt
describe("/api/driver/documents/upload-url", () => {
  const ok = { kind: "rib", contentType: "application/pdf", size: 1000 };

  it("sans jeton -> 401", async () => {
    expect((await uploadUrl(undefined, ok)).status).toBe(401);
  });

  it("refusée : type de document inconnu, format non autorisé, taille 0, négative, décimale, > 10 Mo", async () => {
    const d = await mkDriver("bad");
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...ok, kind: "selfie" }, "INVALID_KIND"],
      [{ ...ok, kind: undefined }, "INVALID_KIND"],
      [{ ...ok, contentType: "text/html" }, "INVALID_CONTENT_TYPE"],
      [{ ...ok, contentType: "image/svg+xml" }, "INVALID_CONTENT_TYPE"],
      [{ ...ok, contentType: "constructor" }, "INVALID_CONTENT_TYPE"],
      [{ ...ok, size: 0 }, "INVALID_SIZE"],
      [{ ...ok, size: -5 }, "INVALID_SIZE"],
      [{ ...ok, size: 1.5 }, "INVALID_SIZE"],
      [{ ...ok, size: "1000" }, "INVALID_SIZE"],
      [{ ...ok, size: 10 * 1024 * 1024 + 1 }, "INVALID_SIZE"],
    ];
    for (const [body, code] of cases) {
      const res = await uploadUrl(d.token, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((await res.json()).code, JSON.stringify(body)).toBe(code);
    }
  });

  it("10 Mo pile acceptés", async () => {
    const d = await mkDriver("max");
    expect((await uploadUrl(d.token, { ...ok, size: 10 * 1024 * 1024 })).status).toBe(200);
  });

  it("refusée : fiche absente (404), suspendue ou rejetée (403)", async () => {
    const none = await mkDriver("none", { noDoc: true });
    expect((await uploadUrl(none.token, ok)).status).toBe(404);
    for (const status of ["suspended", "rejected"]) {
      const d = await mkDriver(status, { status });
      expect((await uploadUrl(d.token, ok)).status, status).toBe(403);
    }
  });

  it("409 DOC_LOCKED pour un chauffeur actif dont le document existe déjà", async () => {
    const d = await mkDriver("lock", {
      status: "active",
      documents: { rib: { path: "drivers/x/rib_1_rib.pdf", filename: "rib.pdf", uploadedAt: Timestamp.now() } },
    });
    const res = await uploadUrl(d.token, ok);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Contactez Izymoto pour remplacer un document validé.", code: "DOC_LOCKED" });
  });

  it("acceptée pour un actif à qui ce document manque, et pour un pending (même avec document)", async () => {
    const act = await mkDriver("act2", {
      status: "active",
      documents: { identityCard: { path: "drivers/x/identityCard_1_a.jpg", filename: "a.jpg", uploadedAt: Timestamp.now() } },
    });
    expect((await uploadUrl(act.token, ok)).status).toBe(200);
    const pend = await mkDriver("pend", {
      documents: { rib: { path: "drivers/x/rib_1_rib.pdf", filename: "rib.pdf", uploadedAt: Timestamp.now() } },
    });
    expect((await uploadUrl(pend.token, ok)).status).toBe(200);
  });

  it("URL signée V4 en PUT : dossier temporaire de l'appelant, type et plage de taille signés, 5 minutes au plus", async () => {
    const d = await mkDriver("sig");
    const res = await uploadUrl(d.token, { ...ok, uid: "autre", driverId: "autre" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.method).toBe("PUT");
    expect(body.headers).toEqual({ "Content-Type": "application/pdf", "x-goog-content-length-range": "1,10485760" });
    const url = new URL(body.url);
    expect(url.pathname).toBe(`/${BUCKET}/driverUploads/${d.uid}/${body.uploadId}`);
    expect(url.searchParams.get("X-Goog-Algorithm")).toBe("GOOG4-RSA-SHA256");
    expect(url.searchParams.get("X-Goog-SignedHeaders")!.split(";").sort()).toEqual([
      "content-type",
      "host",
      "x-goog-content-length-range",
    ]);
    const ttl = Number(url.searchParams.get("X-Goog-Expires"));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300);
    expect(url.searchParams.get("X-Goog-Signature")).toMatch(/^[0-9a-f]{64,}$/);
    expect(new Date(body.expiresAt).getTime()).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

// ================================================================ 3. finalisation
describe("/api/driver/documents/finalize", () => {
  const fin = (d: Actor, uploadId: string, extra: Record<string, unknown> = {}) =>
    finalize(d.token, { uploadId, kind: "rib", filename: "mon rib.pdf", ...extra });

  it("sans jeton -> 401 ; paramètres invalides -> 400 ; dépôt inconnu -> 404", async () => {
    expect((await finalize(undefined, { uploadId: randomUUID(), kind: "rib" })).status).toBe(401);
    const d = await mkDriver("val");
    expect((await fin(d, "pas-un-uuid")).status).toBe(400);
    expect((await fin(d, "../../drivers/x")).status).toBe(400);
    expect((await fin(d, randomUUID(), { kind: "selfie" })).status).toBe(400);
    const res = await fin(d, randomUUID());
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("UPLOAD_NOT_FOUND");
  });

  it("faux JPEG (HTML ou exécutable déclaré image/jpeg) -> 400 et temporaire supprimé, fiche inchangée", async () => {
    const d = await mkDriver("fake");
    for (const data of [HTML, EXE]) {
      const id = await deposit(d.uid, data, undefined, "image/jpeg");
      const res = await fin(d, id);
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("INVALID_FILE_TYPE");
      expect(await exists(`driverUploads/${d.uid}/${id}`)).toBe(false);
    }
    expect((await driverDoc(d.uid)).documents).toEqual({});
    expect((await bucket().getFiles({ prefix: `drivers/${d.uid}/` }))[0]).toHaveLength(0);
    expect(await audits("driver.document.upload")).toHaveLength(0);
  });

  it("fichier vide -> 400 et temporaire supprimé", async () => {
    const d = await mkDriver("empty");
    const id = await deposit(d.uid, Buffer.alloc(0));
    const res = await fin(d, id);
    expect(res.status).toBe(400);
    expect(await exists(`driverUploads/${d.uid}/${id}`)).toBe(false);
  });

  it("fichier de plus de 10 Mo -> 400 INVALID_SIZE et temporaire supprimé", async () => {
    const d = await mkDriver("big");
    const id = await deposit(d.uid, Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]), undefined, "application/pdf");
    const res = await fin(d, id);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_SIZE");
    expect(await exists(`driverUploads/${d.uid}/${id}`)).toBe(false);
    expect((await driverDoc(d.uid)).documents).toEqual({});
  });

  it("uploadId d'un autre compte : refusé (404), le temporaire de l'autre n'est pas touché, rien d'écrit", async () => {
    const a = await mkDriver("owner");
    const b = await mkDriver("thief");
    const id = await deposit(a.uid, PDF, undefined, "application/pdf");
    const res = await fin(b, id);
    expect(res.status).toBe(404);
    expect(await exists(`driverUploads/${a.uid}/${id}`)).toBe(true);
    expect((await driverDoc(b.uid)).documents).toEqual({});
    expect((await driverDoc(a.uid)).documents).toEqual({});
    expect((await bucket().getFiles({ prefix: `drivers/${b.uid}/` }))[0]).toHaveLength(0);
  });

  it("succès : path sous drivers/<uid>/, aucun url, type détecté (et non déclaré), journal, temporaire supprimé", async () => {
    const d = await mkDriver("ok");
    // Type déclaré faux (PDF réel déposé comme image/jpeg) : le type détecté prévaut.
    const id = await deposit(d.uid, PDF, undefined, "image/jpeg");
    const res = await fin(d, id, { uid: "autre" });
    expect(res.status).toBe(200);
    const stored = (await driverDoc(d.uid)).documents.rib;
    expect(Object.keys(stored).sort()).toEqual(["contentType", "filename", "path", "size", "uploadedAt"]);
    expect(stored.url).toBeUndefined();
    expect(stored.path).toMatch(new RegExp(`^drivers/${d.uid}/rib_\\d+_rib\\.pdf$`));
    expect(stored).toMatchObject({ filename: "mon rib.pdf", contentType: "application/pdf", size: PDF.length });
    const file = bucket().file(stored.path);
    expect((await file.getMetadata())[0].contentType).toBe("application/pdf");
    expect((await file.download())[0].equals(PDF)).toBe(true);
    expect(await exists(`driverUploads/${d.uid}/${id}`)).toBe(false);
    const log = await audits("driver.document.upload");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorUid: d.uid, actorRole: "driver", details: { kind: "rib", contentType: "application/pdf" } });
  });

  it("chaque format valide est accepté avec le bon type et la bonne extension", async () => {
    const d = await mkDriver("fmt");
    const cases: Array<[string, Buffer, string, string]> = [
      ["identityCard", JPEG, "image/jpeg", "jpg"],
      ["drivingLicense", PNG, "image/png", "png"],
      ["insurance", PDF, "application/pdf", "pdf"],
      ["motoPhoto", HEIC, "image/heic", "heic"],
    ];
    for (const [kind, data, type, ext] of cases) {
      const id = await deposit(d.uid, data);
      expect((await fin(d, id, { kind })).status, kind).toBe(200);
      const stored = (await driverDoc(d.uid)).documents[kind];
      expect(stored.contentType).toBe(type);
      expect(stored.path.endsWith(`.${ext}`)).toBe(true);
    }
  });

  it("verrou : actif dont le document existe -> 409 DOC_LOCKED, document inchangé, temporaire supprimé", async () => {
    const d = await mkDriver("lock", {
      status: "active",
      documents: { rib: { path: "drivers/x/rib_1_rib.pdf", filename: "ancien.pdf", uploadedAt: Timestamp.now() } },
    });
    const id = await deposit(d.uid, PDF, undefined, "application/pdf");
    const res = await fin(d, id);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("DOC_LOCKED");
    expect((await driverDoc(d.uid)).documents.rib.filename).toBe("ancien.pdf");
    expect(await exists(`driverUploads/${d.uid}/${id}`)).toBe(false);
    expect((await bucket().getFiles({ prefix: `drivers/${d.uid}/` }))[0]).toHaveLength(0);
  });

  it("actif à qui le document manque : dépôt accepté", async () => {
    const d = await mkDriver("act", { status: "active" });
    expect((await fin(d, await deposit(d.uid, PDF))).status).toBe(200);
  });

  it("statut revérifié à la finalisation : suspendu entre-temps -> 403, rien d'écrit, temporaire supprimé", async () => {
    const d = await mkDriver("race");
    const id = await deposit(d.uid, PDF);
    await db().collection("drivers").doc(d.uid).update({ status: "suspended" });
    expect((await fin(d, id)).status).toBe(403);
    expect((await driverDoc(d.uid)).documents).toEqual({});
    expect(await exists(`driverUploads/${d.uid}/${id}`)).toBe(false);
  });

  it("pending qui remplace un document : l'ancien fichier est supprimé, le nouveau enregistré", async () => {
    const d = await mkDriver("repl");
    const first = await fin(d, await deposit(d.uid, PDF));
    const oldPath = (await first.json()).document.path as string;
    expect(await exists(oldPath)).toBe(true);
    await new Promise((r) => setTimeout(r, 5)); // horodatage différent dans le nom
    const second = await fin(d, await deposit(d.uid, PNG), { filename: "nouveau.png" });
    expect(second.status).toBe(200);
    const stored = (await driverDoc(d.uid)).documents.rib;
    expect(stored.path).not.toBe(oldPath);
    expect(stored.contentType).toBe("image/png");
    expect(await exists(oldPath)).toBe(false);
    expect(await exists(stored.path)).toBe(true);
  });

  it("fiche suspendue, rejetée ou absente : refusé", async () => {
    for (const status of ["suspended", "rejected"]) {
      const d = await mkDriver(status, { status });
      const id = await deposit(d.uid, PDF);
      expect((await fin(d, id)).status, status).toBe(403);
      expect(await exists(`driverUploads/${d.uid}/${id}`)).toBe(false);
    }
    const none = await mkDriver("none", { noDoc: true });
    const id = await deposit(none.uid, PDF);
    expect((await fin(none, id)).status).toBe(404);
    expect(await exists(`driverUploads/${none.uid}/${id}`)).toBe(false);
  });

  it("le nom de fichier est nettoyé (caractères de contrôle) et borné", async () => {
    const d = await mkDriver("name");
    const res = await fin(d, await deposit(d.uid, PDF), { filename: `a\u0000b\n${"x".repeat(500)}.pdf` });
    expect(res.status).toBe(200);
    const name = (await driverDoc(d.uid)).documents.rib.filename as string;
    expect(name.length).toBeLessThanOrEqual(200);
    expect(/[\u0000-\u001f]/.test(name)).toBe(false);
  });
});

// ================================================================ suppression
describe("DELETE /api/driver/documents", () => {
  it("sans jeton -> 401 ; type inconnu -> 400 ; document absent -> 404", async () => {
    expect((await deleteDoc(undefined, { kind: "rib" })).status).toBe(401);
    const d = await mkDriver("del0");
    expect((await deleteDoc(d.token, { kind: "selfie" })).status).toBe(400);
    expect((await deleteDoc(d.token, { kind: "rib" })).status).toBe(404);
  });

  it("pending : document et fichier supprimés, journal écrit", async () => {
    const d = await mkDriver("del1");
    const path = (await (await finalize(d.token, { uploadId: await deposit(d.uid, PDF), kind: "rib", filename: "r.pdf" })).json()).document.path;
    expect((await deleteDoc(d.token, { kind: "rib" })).status).toBe(200);
    expect((await driverDoc(d.uid)).documents).toEqual({});
    expect(await exists(path)).toBe(false);
    expect(await audits("driver.document.delete")).toHaveLength(1);
  });

  it("actif : 409 DOC_LOCKED, document et fichier conservés", async () => {
    const d = await mkDriver("del2", { status: "active" });
    const path = `drivers/${d.uid}/rib_1_rib.pdf`;
    await bucket().file(path).save(PDF, { contentType: "application/pdf", resumable: false });
    await db().collection("drivers").doc(d.uid).update({ "documents.rib": { path, filename: "r.pdf", uploadedAt: Timestamp.now() } });
    const res = await deleteDoc(d.token, { kind: "rib" });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("DOC_LOCKED");
    expect((await driverDoc(d.uid)).documents.rib.path).toBe(path);
    expect(await exists(path)).toBe(true);
  });
});

// ================================================================ 4. lecture
describe("lecture des documents par URL signée", () => {
  async function withDoc(label: string, status = "active") {
    const d = await mkDriver(label, { status });
    const path = `drivers/${d.uid}/rib_1_rib.pdf`;
    await bucket().file(path).save(PDF, { contentType: "application/pdf", resumable: false });
    await db().collection("drivers").doc(d.uid).update({ "documents.rib": { path, filename: "r.pdf", uploadedAt: Timestamp.now() } });
    return { d, path };
  }

  it("le chauffeur lit son document : URL V4 en lecture, 5 minutes au plus, aucune écriture au journal", async () => {
    const { d, path } = await withDoc("read");
    const res = await readDoc(d.token, "rib");
    expect(res.status).toBe(200);
    const body = await res.json();
    const url = new URL(body.url);
    expect(url.pathname).toBe(`/${BUCKET}/${path}`);
    expect(url.searchParams.get("X-Goog-Algorithm")).toBe("GOOG4-RSA-SHA256");
    const ttl = Number(url.searchParams.get("X-Goog-Expires"));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300);
    expect(new Date(body.expiresAt).getTime()).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await audits("admin.document.read")).toHaveLength(0);
    // L'émulateur ne vérifie pas la signature : le contenu servi confirme au moins le bon objet.
    const served = await fetch(body.url);
    if (served.ok) expect(Buffer.from(await served.arrayBuffer()).equals(PDF)).toBe(true);
  });

  it("sans jeton -> 401 ; document absent -> 404 ; type inconnu -> 400", async () => {
    const { d } = await withDoc("read2");
    expect((await readDoc(undefined, "rib")).status).toBe(401);
    expect((await readDoc(d.token, "insurance")).status).toBe(404);
    expect((await readDoc(d.token, "selfie")).status).toBe(400);
  });

  it("un autre chauffeur obtient 404 : il ne lit que ses propres documents (uid du jeton)", async () => {
    const { d } = await withDoc("owner");
    const other = await mkDriver("other", { status: "active" });
    expect((await readDoc(other.token, "rib")).status).toBe(404);
    expect((await readDoc(d.token, "rib")).status).toBe(200);
  });

  it("chemin hors de drivers/<uid>/ dans la fiche : refusé", async () => {
    const d = await mkDriver("evil", { status: "active" });
    await db().collection("drivers").doc(d.uid).update({
      "documents.rib": { path: "drivers/autreUid/rib_1_rib.pdf", filename: "r.pdf", uploadedAt: Timestamp.now() },
    });
    expect((await readDoc(d.token, "rib")).status).toBe(404);
  });

  it("admin : URL rendue et lecture journalisée (admin.document.read) ; non-admin 403 ; sans jeton 401", async () => {
    const { d } = await withDoc("adm");
    const admin = await mkAdmin();
    expect((await adminReadDoc(undefined, d.uid, "rib")).status).toBe(401);
    expect((await adminReadDoc(d.token, d.uid, "rib")).status).toBe(403);
    const another = await mkDriver("another", { status: "active" });
    expect((await adminReadDoc(another.token, d.uid, "rib")).status).toBe(403);
    expect(await audits("admin.document.read")).toHaveLength(0);

    const res = await adminReadDoc(admin.token, d.uid, "rib");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Number(new URL(body.url).searchParams.get("X-Goog-Expires"))).toBeLessThanOrEqual(300);
    const log = await audits("admin.document.read");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorUid: admin.uid, actorRole: "admin", targetUid: d.uid, details: { kind: "rib" } });

    expect((await adminReadDoc(admin.token, d.uid, "insurance")).status).toBe(404);
    expect((await adminReadDoc(admin.token, "inconnu", "rib")).status).toBe(404);
    expect((await adminReadDoc(admin.token, d.uid, "selfie")).status).toBe(400);
    expect(await audits("admin.document.read")).toHaveLength(1);
  });
});

// ================================================================ corrections relecture sécurité et QA
describe("durcissements (aller-retour 1)", () => {
  it("la copie finale ne reprend aucune métadonnée du client (jeton, disposition, encodage, cache)", async () => {
    const d = await mkDriver("meta");
    const id = randomUUID();
    await bucket().file(`driverUploads/${d.uid}/${id}`).save(PDF, {
      resumable: false,
      metadata: {
        contentType: "text/html",
        contentDisposition: "inline",
        cacheControl: "public, max-age=31536000",
        metadata: { firebaseStorageDownloadTokens: "jeton-permanent", autre: "x" },
      },
    });
    const res = await finalize(d.token, { uploadId: id, kind: "rib", filename: "r.pdf" });
    expect(res.status).toBe(200);
    const meta = (await bucket().file((await driverDoc(d.uid)).documents.rib.path).getMetadata())[0];
    expect(meta.contentType).toBe("application/pdf");
    expect(meta.contentDisposition).toBe("attachment");
    expect(meta.cacheControl).toBe("private, no-store");
    expect(meta.contentEncoding).toBeUndefined();
    expect(meta.metadata?.firebaseStorageDownloadTokens).toBeUndefined();
    expect(meta.metadata?.autre).toBeUndefined();
  });

  it("même uploadId finalisé deux fois : un seul succès, un seul journal, un seul fichier", async () => {
    const d = await mkDriver("idem");
    const id = await deposit(d.uid, PDF);
    const res = await Promise.all([1, 2].map(() => finalize(d.token, { uploadId: id, kind: "rib", filename: "r.pdf" })));
    const codes = res.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 200)).toHaveLength(1);
    expect(codes.filter((c) => c !== 200).every((c) => c === 409 || c === 404)).toBe(true);
    expect(await audits("driver.document.upload")).toHaveLength(1);
    expect((await bucket().getFiles({ prefix: `drivers/${d.uid}/` }))[0]).toHaveLength(1);
    expect(await exists((await driverDoc(d.uid)).documents.rib.path)).toBe(true);
  });

  it("plafond de 20 URL de dépôt par heure et par chauffeur -> 429 ; un autre chauffeur n'est pas touché", async () => {
    const d = await mkDriver("quota");
    const ok = { kind: "rib", contentType: "application/pdf", size: 10 };
    for (let i = 0; i < 20; i++) expect((await uploadUrl(d.token, ok)).status, `appel ${i + 1}`).toBe(200);
    const res = await uploadUrl(d.token, ok);
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("RATE_LIMITED");
    const other = await mkDriver("quota2");
    expect((await uploadUrl(other.token, ok)).status).toBe(200);
    // Fenêtre écoulée : le compteur repart.
    await db().collection("drivers").doc(d.uid).update({ "uploadUrlQuota.windowStart": Date.now() - 61 * 60 * 1000 });
    expect((await uploadUrl(d.token, ok)).status).toBe(200);
  });

  it("URL de lecture : type et disposition imposés (PDF en téléchargement, image en ligne)", async () => {
    const d = await mkDriver("resp", { status: "active" });
    const types: Record<string, string> = { rib: "application/pdf", identityCard: "image/jpeg" };
    for (const [kind, type] of Object.entries(types)) {
      const path = `drivers/${d.uid}/${kind}_1_${kind}.x`;
      await bucket().file(path).save(PDF, { resumable: false });
      await db().collection("drivers").doc(d.uid).update({ [`documents.${kind}`]: { path, filename: "f", uploadedAt: Timestamp.now(), contentType: type } });
    }
    const pdf = new URL((await (await readDoc(d.token, "rib")).json()).url);
    expect(pdf.searchParams.get("response-content-type")).toBe("application/pdf");
    expect(pdf.searchParams.get("response-content-disposition")).toBe('attachment; filename="rib.pdf"');
    const img = new URL((await (await readDoc(d.token, "identityCard")).json()).url);
    expect(img.searchParams.get("response-content-type")).toBe("image/jpeg");
    expect(img.searchParams.get("response-content-disposition")).toBe('inline; filename="identityCard.jpg"');
  });

  it("route admin : uid hostile -> 400 INVALID_UID", async () => {
    const admin = await mkAdmin();
    const res = await adminReadDoc(admin.token, "a/b", "rib");
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_UID");
  });

  it("route admin : uid avec tiret (comptes seedés de staging) accepté", async () => {
    const admin = await mkAdmin();
    const res = await adminReadDoc(admin.token, "seed-driver", "rib");
    expect(res.status).not.toBe(400);
    expect(res.status).toBeLessThan(500);
  });
});
