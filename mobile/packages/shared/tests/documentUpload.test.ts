import { describe, expect, it } from "vitest";
import {
  deleteDocumentFile,
  fetchDocumentReadUrl,
  uploadDocumentFile,
  type DocumentFile,
  type UploadDeps,
  type UploadFetch,
} from "../src/documentUpload";
import { documentErrorMessage } from "../src/documents";
import { resolveDriverGate } from "../src/driverGate";
import { canManageDocuments } from "../src/documents";

const BASE = "https://izymoto.com";
const PUT_URL = "https://storage.googleapis.com/bucket/driverUploads/uid/u1?X-Goog-Signature=abc";
const SLOT = {
  uploadId: "11111111-2222-3333-4444-555555555555",
  url: PUT_URL,
  method: "PUT",
  headers: { "Content-Type": "image/jpeg", "x-goog-content-length-range": "1,10485760" },
  expiresAt: "2026-12-12T12:00:00Z",
};

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}

function setup(opts: { size?: number; slot?: unknown; putOk?: boolean; putThrows?: boolean; finalize?: { status: number; body: unknown }; readUrl?: unknown } = {}) {
  const calls: Call[] = [];
  const closed = { n: 0 };
  const fetchImpl: UploadFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body });
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, blob: async () => ({ size: 0 }) });
    if (url.startsWith("file:")) {
      return { ok: true, status: 200, json: async () => ({}), blob: async () => ({ size: opts.size ?? 1000, close: () => void closed.n++ }) };
    }
    if (url === PUT_URL) {
      if (opts.putThrows) throw new TypeError("Network request failed");
      return json(opts.putOk === false ? 403 : 200, {});
    }
    if (url === `${BASE}/api/driver/documents/upload-url`) return json(200, "slot" in opts ? opts.slot : SLOT);
    if (url === `${BASE}/api/driver/documents/finalize`) return opts.finalize ? json(opts.finalize.status, opts.finalize.body) : json(200, { kind: "rib" });
    if (url.startsWith(`${BASE}/api/driver/documents/`) && !init?.method) return json(200, { url: opts.readUrl ?? PUT_URL });
    if (init?.method === "GET") return json(200, { url: opts.readUrl ?? PUT_URL });
    return json(200, { ok: true });
  };
  const tokens = { n: 0 };
  const deps: UploadDeps = { baseUrl: BASE, getIdToken: async () => `tok${++tokens.n}`, fetchImpl, storageBucket: "bucket" };
  return { calls, deps, closed };
}

const file: DocumentFile = { kind: "rib", uri: "file:///cache/rib.jpg", contentType: "image/jpeg", filename: "rib.jpg" };

describe("uploadDocumentFile", () => {
  it("ordre : lecture locale, upload-url, PUT, finalize ; Blob libéré", async () => {
    const { calls, deps, closed } = setup();
    await uploadDocumentFile(deps, file);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET file:///cache/rib.jpg",
      `POST ${BASE}/api/driver/documents/upload-url`,
      `PUT ${PUT_URL}`,
      `POST ${BASE}/api/driver/documents/finalize`,
    ]);
    expect(closed.n).toBe(1);
  });

  it("upload-url et finalize portent le jeton ; corps sans uid ni identifiant de compte", async () => {
    const { calls, deps } = setup();
    await uploadDocumentFile(deps, file);
    const [, up, , fin] = calls as [Call, Call, Call, Call];
    expect(up.headers.Authorization).toMatch(/^Bearer tok\d$/);
    expect(fin.headers.Authorization).toMatch(/^Bearer tok\d$/);
    expect(JSON.parse(up.body as string)).toEqual({ kind: "rib", contentType: "image/jpeg", size: 1000 });
    expect(JSON.parse(fin.body as string)).toEqual({ uploadId: SLOT.uploadId, kind: "rib", filename: "rib.jpg" });
    for (const body of [up.body, fin.body]) expect(String(body)).not.toMatch(/uid|userId|driverId|email/i);
  });

  it("le PUT n'a JAMAIS d'Authorization et seulement les deux en-têtes du serveur", async () => {
    const { calls, deps } = setup();
    await uploadDocumentFile(deps, file);
    const put = calls.find((c) => c.method === "PUT")!;
    expect(Object.keys(put.headers).sort()).toEqual(["Content-Type", "x-goog-content-length-range"]);
    expect(put.headers["Content-Type"]).toBe("image/jpeg");
    expect(put.headers["x-goog-content-length-range"]).toBe("1,10485760");
    expect(JSON.stringify(put.headers)).not.toMatch(/authorization|bearer|tok\d/i);
  });

  it("PDF trop lourd : arrêt AVANT tout appel serveur", async () => {
    const { calls, deps, closed } = setup({ size: 10 * 1024 * 1024 + 1 });
    await expect(uploadDocumentFile(deps, { ...file, contentType: "application/pdf", filename: "a.pdf" })).rejects.toMatchObject({
      message: "Ce PDF dépasse 10 Mo. Choisissez un fichier plus léger.",
    });
    expect(calls.map((c) => c.url)).toEqual(["file:///cache/rib.jpg"]);
    expect(closed.n).toBe(1);
  });

  it("fichier vide, format HEIC, type de document inconnu : aucun appel serveur", async () => {
    for (const [f, s] of [
      [file, 0],
      [{ ...file, contentType: "image/heic" }, 100],
      [{ ...file, kind: "inconnu" as never }, 100],
      [{ ...file, kind: "motoPhoto" as const, contentType: "application/pdf" }, 100],
    ] as const) {
      const { calls, deps } = setup({ size: s });
      await expect(uploadDocumentFile(deps, f)).rejects.toBeTruthy();
      expect(calls.filter((c) => c.url.includes("/api/"))).toEqual([]);
    }
  });

  it("jamais de nouvel essai d'upload-url, même en cas d'erreur 429 ou 500", async () => {
    for (const status of [429, 500]) {
      const calls: string[] = [];
      const { deps } = setup();
      const wrapped: UploadDeps = {
        ...deps,
        fetchImpl: async (url, init) => {
          calls.push(url);
          if (url.endsWith("/upload-url")) return { ok: false, status, json: async () => ({ error: "x", code: status === 429 ? "RATE_LIMITED" : undefined }), blob: async () => ({ size: 0 }) };
          return deps.fetchImpl(url, init);
        },
      };
      await expect(uploadDocumentFile(wrapped, file)).rejects.toBeTruthy();
      expect(calls.filter((u) => u.endsWith("/upload-url"))).toHaveLength(1);
      expect(calls.some((u) => u === PUT_URL)).toBe(false);
    }
  });

  it("DOC_LOCKED (409) : message de contact, pas de PUT", async () => {
    const { calls, deps } = setup();
    const wrapped: UploadDeps = {
      ...deps,
      fetchImpl: async (url, init) =>
        url.endsWith("/upload-url")
          ? { ok: false, status: 409, json: async () => ({ error: "texte serveur", code: "DOC_LOCKED" }), blob: async () => ({ size: 0 }) }
          : deps.fetchImpl(url, init),
    };
    const error = await uploadDocumentFile(wrapped, file).catch((e: unknown) => e);
    expect(documentErrorMessage(error)).toBe("Contactez Izymoto pour remplacer un document validé.");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("adresse de dépôt hors storage.googleapis.com : refus, aucun PUT", async () => {
    for (const url of ["http://storage.googleapis.com/b/o", "https://evil.example/b/o", "https://storage.googleapis.com.evil/b/o"]) {
      const { calls, deps } = setup({ slot: { ...SLOT, url } });
      await expect(uploadDocumentFile(deps, file)).rejects.toMatchObject({ code: "UPLOAD_REFUSED" });
      expect(calls.some((c) => c.method === "PUT")).toBe(false);
      expect(calls.some((c) => c.url.endsWith("/finalize"))).toBe(false);
    }
  });

  it("en-têtes du serveur incohérents ou réponse mal formée : refus, aucun PUT", async () => {
    for (const slot of [
      { ...SLOT, headers: { "Content-Type": "application/pdf", "x-goog-content-length-range": "1,5" } },
      { ...SLOT, headers: {} },
      { ...SLOT, headers: null },
      { url: PUT_URL },
      null,
      "texte",
    ]) {
      const { calls, deps } = setup({ slot });
      await expect(uploadDocumentFile(deps, file)).rejects.toBeTruthy();
      expect(calls.some((c) => c.method === "PUT")).toBe(false);
    }
  });

  it("échec du PUT (statut ou réseau) : message dédié, pas de finalize", async () => {
    for (const o of [{ putOk: false }, { putThrows: true }]) {
      const { calls, deps } = setup(o);
      const error = await uploadDocumentFile(deps, file).catch((e: unknown) => e);
      expect(documentErrorMessage(error)).toBe("Échec de l'envoi du fichier. Réessayez.");
      expect(calls.some((c) => c.url.endsWith("/finalize"))).toBe(false);
    }
  });

  it("UPLOAD_ALREADY_USED à la finalisation = succès", async () => {
    const { deps } = setup({ finalize: { status: 409, body: { error: "déjà", code: "UPLOAD_ALREADY_USED" } } });
    await expect(uploadDocumentFile(deps, file)).resolves.toBeUndefined();
  });

  it("autres erreurs de finalisation : propagées (envoi expiré)", async () => {
    const { deps } = setup({ finalize: { status: 404, body: { error: "x", code: "UPLOAD_NOT_FOUND" } } });
    const error = await uploadDocumentFile(deps, file).catch((e: unknown) => e);
    expect(documentErrorMessage(error)).toBe("Envoi expiré, recommencez.");
  });

  it("un jeton frais est demandé pour chaque appel au serveur", async () => {
    const { calls, deps } = setup();
    await uploadDocumentFile(deps, file);
    const tokens = calls.filter((c) => c.headers.Authorization).map((c) => c.headers.Authorization);
    expect(new Set(tokens).size).toBe(tokens.length);
  });
});

describe("suppression et lecture", () => {
  it("DELETE /api/driver/documents { kind } avec le jeton", async () => {
    const { calls, deps } = setup();
    await deleteDocumentFile(deps, "insurance");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "DELETE", url: `${BASE}/api/driver/documents` });
    expect(calls[0]?.headers.Authorization).toMatch(/^Bearer tok/);
    expect(JSON.parse(calls[0]?.body as string)).toEqual({ kind: "insurance" });
  });

  it("type inconnu : aucun appel", async () => {
    const { calls, deps } = setup();
    await expect(deleteDocumentFile(deps, "../x" as never)).rejects.toBeTruthy();
    await expect(fetchDocumentReadUrl(deps, "../../etc" as never)).rejects.toBeTruthy();
    expect(calls).toEqual([]);
  });

  it("lecture : GET sans corps ni Content-Type, avec le jeton ; l'URL rendue est vérifiée", async () => {
    const { calls, deps } = setup();
    expect(await fetchDocumentReadUrl(deps, "identityCard")).toBe(PUT_URL);
    expect(calls[0]).toMatchObject({ method: "GET", url: `${BASE}/api/driver/documents/identityCard` });
    expect(calls[0]?.body).toBeUndefined();
    expect(calls[0]?.headers["Content-Type"]).toBeUndefined();
    expect(calls[0]?.headers.Authorization).toMatch(/^Bearer tok/);
  });

  it("lecture : adresse hors Google Cloud Storage refusée", async () => {
    const { deps } = setup({ readUrl: "https://evil.example/x" });
    await expect(fetchDocumentReadUrl(deps, "identityCard")).rejects.toBeTruthy();
  });
});

describe("accès à l'écran des documents", () => {
  it("actif et en attente seulement ; en attente n'est PAS actif (ni offres, ni courses)", () => {
    expect(canManageDocuments("active")).toBe(true);
    expect(canManageDocuments("pending")).toBe(true);
    for (const k of ["blocked", "not-driver", "", null, undefined, "Active", "PENDING"]) expect(canManageDocuments(k)).toBe(false);
    expect(resolveDriverGate("driver", "pending")).toEqual({ kind: "pending" });
    expect(resolveDriverGate("driver", "pending").kind).not.toBe("active");
    expect(canManageDocuments(resolveDriverGate("driver", "rejected").kind)).toBe(false);
    expect(canManageDocuments(resolveDriverGate("client", "active").kind)).toBe(false);
  });
});
