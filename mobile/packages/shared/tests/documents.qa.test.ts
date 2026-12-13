import { describe, expect, it } from "vitest";
import { ApiError } from "../src/apiClient";
import { fetchDocumentReadUrl, uploadDocumentFile, type DocumentFile, type UploadDeps, type UploadFetch } from "../src/documentUpload";
import { DOC_KINDS, canManageDocuments, documentErrorMessage, documentRows, type DriverDocuments } from "../src/documents";
import { resolveDriverGate } from "../src/driverGate";
import { withTempCleanup } from "../src/tempFiles";

// QA du lot M3c : cas croisés (statut x lignes, réseau, secrets dans les messages, nettoyage autour de l'envoi).

const BASE = "https://izymoto.com";
const PUT_URL = "https://storage.googleapis.com/bucket/driverUploads/uid/u1?X-Goog-Signature=SECRETSIG&X-Goog-Credential=cred";
const TOKEN = "eyJSECRETTOKEN.payload.sig";
const SLOT = { uploadId: "11111111-2222-3333-4444-555555555555", url: PUT_URL, method: "PUT", headers: { "Content-Type": "image/jpeg", "x-goog-content-length-range": "1,10485760" } };
const file: DocumentFile = { kind: "rib", uri: "file:///cache/rib.jpg", contentType: "image/jpeg", filename: "rib.jpg" };
const CACHE = "file:///data/user/0/com.izymoto.chauffeur/cache/";

type Step = (url: string, init?: { method?: string }) => { status: number; body?: unknown } | "throw" | undefined;

function make(step: Step = () => undefined, size = 1000) {
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  const fetchImpl: UploadFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {} });
    const r = step(url, init);
    if (r === "throw") throw new TypeError(`Network request failed ${url} ${TOKEN}`);
    if (r) return { ok: r.status < 400, status: r.status, json: async () => r.body ?? {}, blob: async () => ({ size: 0 }) };
    if (url.startsWith("file:")) return { ok: true, status: 200, json: async () => ({}), blob: async () => ({ size, close() {} }) };
    if (url === PUT_URL) return { ok: true, status: 200, json: async () => ({}), blob: async () => ({ size: 0 }) };
    if (url.endsWith("/upload-url")) return { ok: true, status: 200, json: async () => SLOT, blob: async () => ({ size: 0 }) };
    return { ok: true, status: 200, json: async () => ({ ok: true }), blob: async () => ({ size: 0 }) };
  };
  const deps: UploadDeps = { baseUrl: BASE, getIdToken: async () => TOKEN, fetchImpl, storageBucket: "bucket" };
  return { calls, deps };
}

const noSecret = (m: string) => {
  expect(m).not.toContain("SECRETSIG");
  expect(m).not.toContain("SECRETTOKEN");
  expect(m).not.toMatch(/googleapis|X-Goog|Bearer|https?:\/\//);
};

describe("canManageDocuments par statut serveur", () => {
  it("actif et en attente seulement, quel que soit le statut brut", () => {
    const allowed: Record<string, boolean> = { active: true, pending: true, rejected: false, suspended: false, blocked: false, "": false, weird: false, ACTIVE: false };
    for (const [status, ok] of Object.entries(allowed)) expect(canManageDocuments(resolveDriverGate("driver", status).kind), status).toBe(ok);
    expect(canManageDocuments(resolveDriverGate("driver", undefined).kind)).toBe(false);
    expect(canManageDocuments(resolveDriverGate("admin", "active").kind)).toBe(false);
    expect(canManageDocuments(resolveDriverGate(undefined, "pending").kind)).toBe(false);
  });
});

describe("documentRows : matrice complète", () => {
  const all: DriverDocuments = Object.fromEntries(DOC_KINDS.map((k) => [k, { filename: "f", uploadedAt: new Date("2026-12-12T12:00:00Z"), contentType: "image/jpeg" as const }]));
  it("actif avec tout déposé : rien n'est remplaçable ni supprimable, tout est consultable", () => {
    for (const r of documentRows(all, "active")) expect(r).toMatchObject({ state: "validated", deposit: "none", canDelete: false, canView: true });
  });
  it("pending sans rien : tout est à déposer, rien à voir ni supprimer", () => {
    for (const r of documentRows({}, "pending")) expect(r).toMatchObject({ state: "missing", deposit: "add", canDelete: false, canView: false });
  });
  it("actif sans rien : tout déposable (type manquant), jamais supprimable", () => {
    for (const r of documentRows({}, "active")) expect(r).toMatchObject({ state: "missing", deposit: "add", canDelete: false });
  });
  it("le chemin de stockage n'apparaît dans aucune ligne", () => {
    const raw = JSON.stringify(documentRows({ rib: { filename: "f", uploadedAt: null, contentType: null } }, "pending"));
    expect(raw).not.toMatch(/path|drivers\//);
  });
});

describe("envoi : réseau et refus, jamais de PUT sans URL signée valide", () => {
  it("réseau coupé à l'obtention de l'URL : message générique, aucun PUT, aucun secret", async () => {
    const { calls, deps } = make((url) => (url.endsWith("/upload-url") ? "throw" : undefined));
    const e = await uploadDocumentFile(deps, file).catch((x: unknown) => x);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    noSecret(documentErrorMessage(e));
    expect(documentErrorMessage(e)).toMatch(/connexion/);
  });
  it("lecture du fichier local impossible : aucun appel serveur", async () => {
    const { calls, deps } = make((url) => (url.startsWith("file:") ? "throw" : undefined));
    const e = await uploadDocumentFile(deps, file).catch((x: unknown) => x);
    expect(calls.filter((c) => c.url.includes("/api/") || c.method === "PUT")).toEqual([]);
    noSecret(documentErrorMessage(e));
  });
  it("401 sur upload-url : session expirée, aucun PUT ; 401 sur finalize : idem", async () => {
    for (const where of ["/upload-url", "/finalize"]) {
      const { calls, deps } = make((url) => (url.endsWith(where) ? { status: 401, body: { error: `jeton ${TOKEN} refusé` } } : undefined));
      const e = await uploadDocumentFile(deps, file).catch((x: unknown) => x);
      expect(documentErrorMessage(e)).toBe("Votre session a expiré. Reconnectez-vous.");
      if (where === "/upload-url") expect(calls.some((c) => c.method === "PUT")).toBe(false);
    }
  });
  it("429 puis 409 : messages dédiés de bout en bout, un seul appel upload-url", async () => {
    const r429 = make((u) => (u.endsWith("/upload-url") ? { status: 429, body: { error: "x", code: "RATE_LIMITED" } } : undefined));
    expect(documentErrorMessage(await uploadDocumentFile(r429.deps, file).catch((x: unknown) => x))).toBe("Trop de dépôts demandés. Réessayez dans une heure.");
    expect(r429.calls.filter((c) => c.url.endsWith("/upload-url"))).toHaveLength(1);
    const r409 = make((u) => (u.endsWith("/upload-url") ? { status: 409, body: { error: "x", code: "DOC_LOCKED" } } : undefined));
    expect(documentErrorMessage(await uploadDocumentFile(r409.deps, file).catch((x: unknown) => x))).toBe("Contactez Izymoto pour remplacer un document validé.");
  });
  it("URL signée absente, vide ou non texte : aucun PUT", async () => {
    for (const url of [undefined, "", null, 42, {}, [PUT_URL], " " + PUT_URL, PUT_URL + "\n"]) {
      const { calls, deps } = make((u) => (u.endsWith("/upload-url") ? { status: 200, body: { ...SLOT, url } } : undefined));
      await expect(uploadDocumentFile(deps, file)).rejects.toBeTruthy();
      expect(calls.some((c) => c.method === "PUT"), String(url)).toBe(false);
    }
  });
  it("PDF trop lourd et type interdit : refusés avant tout appel, messages sans secret", async () => {
    const pdf: DocumentFile = { ...file, uri: "file:///cache/a.pdf", contentType: "application/pdf", filename: "a.pdf" };
    const big = make(undefined, 10 * 1024 * 1024 + 1);
    const e1 = await uploadDocumentFile(big.deps, pdf).catch((x: unknown) => x);
    expect(big.calls.filter((c) => !c.url.startsWith("file:"))).toEqual([]);
    expect(documentErrorMessage(e1)).toMatch(/10 Mo/);
    for (const contentType of ["image/heic", "image/png", "text/html", "application/octet-stream", ""]) {
      const m = make();
      await expect(uploadDocumentFile(m.deps, { ...file, contentType })).rejects.toBeTruthy();
      expect(m.calls.filter((c) => !c.url.startsWith("file:"))).toEqual([]);
    }
  });
  it("le jeton ne part jamais vers Google Cloud Storage ni dans une URL", async () => {
    const { calls, deps } = make();
    await uploadDocumentFile(deps, file);
    for (const c of calls) {
      expect(c.url).not.toContain("SECRETTOKEN");
      if (c.url.includes("googleapis")) expect(JSON.stringify(c.headers)).not.toMatch(/SECRETTOKEN|authorization/i);
    }
  });
});

describe("aucune URL signée ni jeton dans les messages affichés", () => {
  it("le texte du serveur ou du SDK n'est jamais repris", () => {
    const hostile = [
      new ApiError(400, "WHATEVER", `échec ${PUT_URL} ${TOKEN}`),
      new ApiError(500, undefined, `boom ${PUT_URL}`),
      new ApiError(401, undefined, `Bearer ${TOKEN}`),
      new TypeError(`Network request failed: ${PUT_URL}`),
      Object.assign(new Error(TOKEN), { status: 418 }),
    ];
    for (const e of hostile) noSecret(documentErrorMessage(e));
  });
  it("lecture : URL refusée ou erreur réseau, message sans l'adresse reçue", async () => {
    const bad = make((u) => (u.includes("/documents/rib") ? { status: 200, body: { url: "https://evil.example/x?X-Goog-Signature=SECRETSIG" } } : undefined));
    const e = await fetchDocumentReadUrl(bad.deps, "rib").catch((x: unknown) => x);
    noSecret(documentErrorMessage(e));
    const net = make((u) => (u.includes("/documents/rib") ? "throw" : undefined));
    noSecret(documentErrorMessage(await fetchDocumentReadUrl(net.deps, "rib").catch((x: unknown) => x)));
  });
});

describe("nettoyage autour de l'envoi (withTempCleanup + uploadDocumentFile)", () => {
  const TEMP = [`${CACHE}ImagePicker/orig.jpg`, `${CACHE}ImageManipulator/a.jpg`];
  const run = async (step?: Step, uris: (string | null)[] = TEMP) => {
    const removed: string[] = [];
    const { calls, deps } = make(step);
    const out = await withTempCleanup(uris, CACHE, (u) => void removed.push(u), () => uploadDocumentFile(deps, file)).then(() => "ok", (e: unknown) => e);
    return { removed, calls, out };
  };
  it("succès : fichiers du cache effacés, après la finalisation", async () => {
    const { removed, out } = await run();
    expect(out).toBe("ok");
    expect(removed).toEqual(TEMP);
  });
  it("échec réseau, 409 ou trop lourd : fichiers effacés quand même, erreur d'origine conservée", async () => {
    for (const step of [(u: string) => (u.endsWith("/upload-url") ? ("throw" as const) : undefined), (u: string) => (u.endsWith("/upload-url") ? { status: 409, body: { code: "DOC_LOCKED" } } : undefined)]) {
      const { removed, out } = await run(step);
      expect(removed).toEqual(TEMP);
      expect(out).toBeInstanceOf(Error);
    }
  });
  it("galerie, content://, traversée de chemin et null : jamais supprimés", async () => {
    const hostile = ["content://media/external/images/media/1", "file:///storage/emulated/0/DCIM/IMG.jpg", `${CACHE}../files/secret.jpg`, `${CACHE}%2e%2e/x`, null];
    const { removed } = await run(undefined, [...hostile, TEMP[0] as string]);
    expect(removed).toEqual([TEMP[0]]);
  });
});
