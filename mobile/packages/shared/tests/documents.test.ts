import { describe, expect, it } from "vitest";
import * as server from "../../../../lib/drivers/documents";
import { ApiError } from "../src/apiClient";
import {
  DOC_KINDS,
  DOC_LABELS,
  DocumentFlowError,
  MAX_DOC_BYTES,
  PHOTO_PASSES,
  REQUIRED_DOCS,
  allowedSources,
  checkLocalFile,
  documentErrorMessage,
  documentRows,
  hydrateDriverDocuments,
  isAllowedUploadUrl,
  isDocKind,
  requiredProgress,
  uploadHeaders,
} from "../src/documents";

const GOOD = "https://storage.googleapis.com/bucket/driverUploads/uid/abc?X-Goog-Signature=1";

describe("miroir de lib/drivers/documents.ts", () => {
  it("types, obligatoires, libellés, taille maximale identiques au serveur", () => {
    expect([...DOC_KINDS]).toEqual([...server.DOC_KINDS]);
    expect([...REQUIRED_DOCS]).toEqual([...server.REQUIRED_DOCS]);
    expect(DOC_LABELS).toEqual(server.DOC_LABELS);
    expect(MAX_DOC_BYTES).toBe(server.MAX_DOC_BYTES);
    for (const k of ["identityCard", "motoPhoto", "x", "", null, undefined, 3, {}, "__proto__", "constructor"]) {
      expect(isDocKind(k)).toBe(server.isDocKind(k));
    }
  });
  it("5 obligatoires, la photo de la moto est optionnelle", () => {
    expect(REQUIRED_DOCS).toHaveLength(5);
    expect(REQUIRED_DOCS).not.toContain("motoPhoto");
  });
});

describe("hydrateDriverDocuments (données hostiles)", () => {
  const ts = { toDate: () => new Date("2026-12-01T10:00:00Z") };
  it("garde filename, uploadedAt et contentType ; jamais le chemin", () => {
    const out = hydrateDriverDocuments({
      rib: { path: "drivers/u/rib_1.pdf", filename: "rib.pdf", uploadedAt: ts, contentType: "application/pdf", size: 5 },
    });
    expect(out.rib).toEqual({ filename: "rib.pdf", uploadedAt: new Date("2026-12-01T10:00:00Z"), contentType: "application/pdf" });
    expect(JSON.stringify(out)).not.toContain("drivers/u");
  });
  it("sans path chaîne non vide : le document n'existe pas", () => {
    const out = hydrateDriverDocuments({ rib: {}, insurance: { path: 3 }, identityCard: { path: "" }, drivingLicense: { path: null }, motoPhoto: { path: ["x"] } });
    expect(out).toEqual({});
  });
  it("ensemble non objet, tableau, null, chaîne : vide", () => {
    for (const v of [undefined, null, 0, "x", true, [], [{ path: "a" }], () => 1]) expect(hydrateDriverDocuments(v)).toEqual({});
  });
  it("types inconnus ignorés, prototype ignoré, valeurs hostiles neutralisées", () => {
    const hostile = JSON.parse('{"__proto__":{"path":"x"},"constructor":{"path":"x"},"inconnu":{"path":"x"},"rib":{"path":"p","filename":{"a":1},"uploadedAt":"hier","contentType":"text/html"}}');
    const out = hydrateDriverDocuments(hostile);
    expect(Object.keys(out)).toEqual(["rib"]);
    expect(out.rib).toEqual({ filename: "", uploadedAt: null, contentType: null });
    expect(Object.prototype.hasOwnProperty.call({}, "path")).toBe(false);
  });
  it("nom de fichier tronqué à 200 caractères", () => {
    expect(hydrateDriverDocuments({ rib: { path: "p", filename: "a".repeat(5000) } }).rib?.filename).toHaveLength(200);
  });
});

describe("documentRows", () => {
  const docs = hydrateDriverDocuments({
    identityCard: { path: "p", filename: "id.jpg", uploadedAt: new Date("2026-12-12T12:00:00Z"), contentType: "image/jpeg" },
  });
  it("pending : manquant « À déposer », présent « Reçu le … — en cours de vérification » avec voir / remplacer / supprimer", () => {
    const rows = documentRows(docs, "pending");
    expect(rows.map((r) => r.kind)).toEqual([...DOC_KINDS]);
    const id = rows.find((r) => r.kind === "identityCard")!;
    expect(id).toMatchObject({ state: "received", statusText: "Reçu le 12/12/2026 — en cours de vérification", canView: true, deposit: "replace", canDelete: true });
    const rib = rows.find((r) => r.kind === "rib")!;
    expect(rib).toMatchObject({ state: "missing", statusText: "À déposer", canView: false, deposit: "add", canDelete: false, required: true });
  });
  it("actif : « Validé », voir seulement, message de contact ; un type manquant reste déposable", () => {
    const rows = documentRows(docs, "active");
    const id = rows.find((r) => r.kind === "identityCard")!;
    expect(id).toMatchObject({ state: "validated", statusText: "Validé", canView: true, deposit: "none", canDelete: false, hint: "Contactez Izymoto pour remplacer un document validé." });
    expect(rows.find((r) => r.kind === "insurance")).toMatchObject({ state: "missing", deposit: "add", canDelete: false });
  });
  it("photo de la moto facultative", () => {
    expect(documentRows({}, "pending").find((r) => r.kind === "motoPhoto")?.required).toBe(false);
  });
  it("date absente : « Reçu — en cours de vérification »", () => {
    const rows = documentRows({ rib: { filename: "", uploadedAt: null, contentType: null } }, "pending");
    expect(rows.find((r) => r.kind === "rib")?.statusText).toBe("Reçu — en cours de vérification");
  });
  it("statut bloqué, inconnu ou vide : aucune ligne", () => {
    for (const s of ["rejected", "suspended", "Active", "", "x"]) expect(documentRows(docs, s)).toEqual([]);
  });
  it("progression : n sur 5 obligatoires (la photo ne compte pas)", () => {
    expect(requiredProgress({}).text).toBe("0 sur 5 documents obligatoires reçus");
    const d = (k: string) => [k, { filename: "", uploadedAt: null, contentType: null }];
    expect(requiredProgress(Object.fromEntries([d("rib"), d("motoPhoto"), d("insurance")])).text).toBe("2 sur 5 documents obligatoires reçus");
    expect(requiredProgress(Object.fromEntries(REQUIRED_DOCS.map(d))).received).toBe(5);
  });
});

describe("sources et compression", () => {
  it("pas de PDF pour la photo de la moto", () => {
    expect(allowedSources("motoPhoto")).toEqual(["camera", "library"]);
    expect(allowedSources("rib")).toEqual(["camera", "library", "pdf"]);
  });
  it("deux passages : 2000 px / 0,7 puis 1600 px / 0,5", () => {
    expect(PHOTO_PASSES).toEqual([
      { maxSide: 2000, quality: 0.7 },
      { maxSide: 1600, quality: 0.5 },
    ]);
  });
});

describe("checkLocalFile", () => {
  const MB10 = 10 * 1024 * 1024;
  it("JPEG et PDF acceptés de 1 octet à 10 Mo", () => {
    expect(checkLocalFile("rib", "image/jpeg", 1).ok).toBe(true);
    expect(checkLocalFile("rib", "image/jpeg", MB10).ok).toBe(true);
    expect(checkLocalFile("rib", "application/pdf", MB10).ok).toBe(true);
  });
  it("0 octet : vide", () => {
    expect(checkLocalFile("rib", "image/jpeg", 0)).toMatchObject({ ok: false, reason: "empty" });
  });
  it("10 Mo + 1 : trop gros, PDF et photo n'ont pas le même message", () => {
    const pdf = checkLocalFile("rib", "application/pdf", MB10 + 1);
    const jpg = checkLocalFile("rib", "image/jpeg", MB10 + 1);
    expect(pdf).toMatchObject({ ok: false, reason: "too-big", message: "Ce PDF dépasse 10 Mo. Choisissez un fichier plus léger." });
    expect(jpg).toMatchObject({ ok: false, reason: "too-big" });
  });
  it("HEIC, PNG, texte, inconnu refusés", () => {
    for (const t of ["image/heic", "image/png", "text/html", "", undefined, null, 5, "IMAGE/JPEG"]) {
      expect(checkLocalFile("rib", t, 1000)).toMatchObject({ ok: false, reason: "type", message: "Format non accepté (photo ou PDF)." });
    }
  });
  it("PDF refusé pour la photo de la moto", () => {
    expect(checkLocalFile("motoPhoto", "application/pdf", 10)).toMatchObject({ ok: false, reason: "type" });
  });
  it("taille non entière, négative, NaN, Infinity, chaîne : refusée", () => {
    for (const s of [-1, 1.5, NaN, Infinity, "10", null, undefined]) expect(checkLocalFile("rib", "image/jpeg", s).ok).toBe(false);
  });
});

describe("uploadHeaders", () => {
  const ok = { "Content-Type": "application/pdf", "x-goog-content-length-range": "1,10485760" };
  it("reprend seulement Content-Type et x-goog-content-length-range", () => {
    expect(uploadHeaders({ ...ok, Authorization: "Bearer x", Cookie: "a=b", "X-Autre": "1" }, "application/pdf")).toEqual(ok);
  });
  it("insensible à la casse des noms", () => {
    expect(uploadHeaders({ "content-type": "image/jpeg", "X-Goog-Content-Length-Range": "1,5" }, "image/jpeg")).toEqual({ "Content-Type": "image/jpeg", "x-goog-content-length-range": "1,5" });
  });
  it("type différent de celui demandé, plage absente ou invalide, valeur non chaîne : refusé", () => {
    expect(uploadHeaders(ok, "image/jpeg")).toBeNull();
    expect(uploadHeaders({ "Content-Type": "application/pdf" }, "application/pdf")).toBeNull();
    expect(uploadHeaders({ ...ok, "x-goog-content-length-range": "1,10\r\nX: y" }, "application/pdf")).toBeNull();
    expect(uploadHeaders({ ...ok, "x-goog-content-length-range": "abc" }, "application/pdf")).toBeNull();
    expect(uploadHeaders({ ...ok, "x-goog-content-length-range": 5 }, "application/pdf")).toBeNull();
    for (const v of [null, undefined, "x", 3, [], [ok]]) expect(uploadHeaders(v, "application/pdf")).toBeNull();
  });
});

describe("isAllowedUploadUrl", () => {
  it("https vers storage.googleapis.com seulement", () => {
    expect(isAllowedUploadUrl(GOOD, "bucket")).toBe(true);
    for (const u of [
      "http://storage.googleapis.com/b/o",
      "https://evil.com/b/o",
      "https://storage.googleapis.com.evil/b/o",
      "https://storage.googleapis.com.evil.com/b/o",
      "https://storage.googleapis.com@evil.com/b/o",
      "https://storage.googleapis.com:8443/b/o",
      "https://user:pw@storage.googleapis.com/b/o",
      "https://storage.googleapis.com\\@evil.com/b/o",
      "https://storage.googleapis.com/",
      "https://storage.googleapis.com",
      "https://STORAGE.googleapis.com/b/o",
      "//storage.googleapis.com/b/o",
      " https://storage.googleapis.com/b/o",
      "https://storage.googleapis.com/b/o p",
      "https://storage.googleapis.com/b/o\n",
      "ftp://storage.googleapis.com/b/o",
      "javascript:alert(1)",
      "",
      null,
      undefined,
      42,
      {},
    ]) {
      expect(isAllowedUploadUrl(u, "bucket")).toBe(false);
    }
  });
});

describe("documentErrorMessage", () => {
  const api = (status: number, code?: string) => new ApiError(status, code, "texte brut du serveur");
  it("tous les codes connus", () => {
    expect(documentErrorMessage(api(409, "DOC_LOCKED"))).toBe("Contactez Izymoto pour remplacer un document validé.");
    expect(documentErrorMessage(api(429, "RATE_LIMITED"))).toBe("Trop de dépôts demandés. Réessayez dans une heure.");
    expect(documentErrorMessage(api(429))).toBe("Trop de dépôts demandés. Réessayez dans une heure.");
    expect(documentErrorMessage(api(400, "INVALID_CONTENT_TYPE"))).toBe("Format non accepté (photo ou PDF).");
    expect(documentErrorMessage(api(400, "INVALID_FILE_TYPE"))).toBe("Format non accepté (photo ou PDF).");
    expect(documentErrorMessage(api(400, "INVALID_SIZE"))).toBe("Fichier vide ou trop volumineux (10 Mo maximum).");
    expect(documentErrorMessage(api(404, "UPLOAD_NOT_FOUND"))).toBe("Envoi expiré, recommencez.");
    expect(documentErrorMessage(api(400, "INVALID_UPLOAD"))).toBe("Envoi expiré, recommencez.");
    expect(documentErrorMessage(api(503, "UPLOAD_BUSY"))).toBe("Réessayez dans un instant.");
    expect(documentErrorMessage(api(403, "DRIVER_NOT_ALLOWED"))).toBe("Votre compte ne permet pas de déposer de document.");
    expect(documentErrorMessage(api(404, "NO_DRIVER"))).toBe("Votre compte ne permet pas de déposer de document.");
    expect(documentErrorMessage(api(404, "NO_DOCUMENT"))).toBe("Document introuvable.");
    expect(documentErrorMessage(api(400, "INVALID_KIND"))).toBe("Type de document inconnu.");
  });
  it("401 : session expirée ; 5xx : serveur indisponible", () => {
    expect(documentErrorMessage(api(401))).toBe("Votre session a expiré. Reconnectez-vous.");
    expect(documentErrorMessage(api(500))).toMatch(/momentanément indisponible/);
  });
  it("échec du PUT et refus locaux : leur propre message", () => {
    expect(documentErrorMessage(new DocumentFlowError("PUT_FAILED", "Échec de l'envoi du fichier. Réessayez."))).toBe("Échec de l'envoi du fichier. Réessayez.");
  });
  it("jamais de texte brut : code inconnu, objet quelconque, chaîne, null", () => {
    for (const e of [api(400, "WHATEVER"), api(418), new Error("TypeError: Network request failed"), "boom", null, undefined, { status: "x" }, { code: "DOC_LOCKED" }]) {
      const m = documentErrorMessage(e);
      expect(m).not.toMatch(/brut|Network request|boom/);
      expect(m.length).toBeGreaterThan(10);
    }
  });
  it("code hérité du prototype ignoré", () => {
    expect(documentErrorMessage({ status: 400, code: "constructor" })).not.toMatch(/function|Object/);
    expect(documentErrorMessage({ status: 400, code: "__proto__" })).toBe("Le document n'a pas pu être traité. Vérifiez votre connexion et réessayez.");
  });
});
