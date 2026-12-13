import { describe, expect, it } from "vitest";
import { fetchDocumentPreview, type UploadDeps, type UploadFetch } from "../src/documentUpload";
import { isAllowedUploadUrl } from "../src/documents";

const BUCKET = "izymoto-staging.appspot.com";
const READ = `https://storage.googleapis.com/${BUCKET}/drivers/uid/identityCard_1.jpg?X-Goog-Signature=SECRETSIG`;
const BASE = "https://izymoto.com";

describe("isAllowedUploadUrl : bucket de l'appli seulement (format chemin émis par le serveur)", () => {
  it("accepte https://storage.googleapis.com/<bucket>/<objet>", () => {
    expect(isAllowedUploadUrl(READ, BUCKET)).toBe(true);
    expect(isAllowedUploadUrl(`https://storage.googleapis.com/x.firebasestorage.app/driverUploads/u/1?a=b`, "x.firebasestorage.app")).toBe(true);
  });
  it("refuse un autre bucket, un préfixe de bucket, le style sous-domaine, un bucket absent ou mal formé", () => {
    for (const u of [
      `https://storage.googleapis.com/autre-bucket/o?x=1`,
      `https://storage.googleapis.com/${BUCKET}-evil/o?x=1`,
      `https://storage.googleapis.com/${BUCKET}`,
      `https://storage.googleapis.com/${BUCKET}/`,
      `https://${BUCKET}.storage.googleapis.com/o?x=1`,
      `http://storage.googleapis.com/${BUCKET}/o`,
      `https://storage.googleapis.com/${BUCKET.toUpperCase()}/o`,
      `https://storage.googleapis.com/${BUCKET}/o p`,
      `https://storage.googleapis.com/${BUCKET}/o#x`,
      `https://storage.googleapis.com/${BUCKET}/o\\x`,
    ]) expect(isAllowedUploadUrl(u, BUCKET)).toBe(false);
    for (const b of [undefined, null, "", "a", 3, {}, "bad bucket", "../x", "b/c", "x?y"]) {
      expect(isAllowedUploadUrl(READ, b)).toBe(false);
      expect(isAllowedUploadUrl(`https://storage.googleapis.com/${String(b)}/o`, b)).toBe(false);
    }
  });
});

const JPEG_DATA = "data:image/jpeg;base64,/9j/4AAQ";

function setup(o: { readUrl?: string; getOk?: boolean; size?: number; dataUri?: unknown; convertThrows?: boolean } = {}) {
  const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
  const closed = { n: 0 };
  const fetchImpl: UploadFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {} });
    if (url === `${BASE}/api/driver/documents/identityCard`) {
      return { ok: true, status: 200, json: async () => ({ url: o.readUrl ?? READ }), blob: async () => ({ size: 0 }) };
    }
    return { ok: o.getOk !== false, status: o.getOk === false ? 403 : 200, json: async () => ({}), blob: async () => ({ size: o.size ?? 1000, close: () => void closed.n++ }) };
  };
  const deps: UploadDeps = { baseUrl: BASE, getIdToken: async () => "tokSECRET", fetchImpl, storageBucket: BUCKET };
  const toDataUrl = async () => {
    if (o.convertThrows) throw new Error(`échec ${READ}`);
    return (o.dataUri ?? JPEG_DATA) as string;
  };
  return { calls, deps, toDataUrl, closed };
}

describe("isAllowedUploadUrl : traversées et encodages détournés", () => {
  const P = `https://storage.googleapis.com/${BUCKET}/`;
  it("refuse . .. %2e %2f %5c \\ dans l'objet", () => {
    for (const o of ["../x", "./x", "a/../x", "a/./x", "%2e%2e/x", "%2E%2e/x", "a%2fb", "a%2Fb", "a%5Cb", "a%5cb", "a\\b", "x/..?s=1", "a%00b"]) {
      expect(isAllowedUploadUrl(P + o, BUCKET)).toBe(false);
    }
    expect(isAllowedUploadUrl(P + "?s=1", BUCKET)).toBe(false);
  });
  it("accepte une URL signée v4 réelle (noms du serveur, %2F dans la signature)", () => {
    const q = "?X-Goog-Algorithm=GOOG4-RSA-SHA256&X-Goog-Credential=sa%40p.iam.gserviceaccount.com%2F20261213%2Fauto%2Fstorage%2Fgoog4_request&X-Goog-Date=20261213T100000Z&X-Goog-Expires=300&X-Goog-SignedHeaders=host&X-Goog-Signature=abcdef0123";
    expect(isAllowedUploadUrl(P + "drivers/uid123/identityCard_1797126808832_identityCard.jpg" + q, BUCKET)).toBe(true);
    expect(isAllowedUploadUrl(P + "driverUploads/uid123/11111111-2222-3333-4444-555555555555" + q, BUCKET)).toBe(true);
  });
});

describe("fetchDocumentPreview", () => {
  it("télécharge l'URL signée SANS jeton, en mémoire, et rend une data URI ; Blob libéré", async () => {
    const { calls, deps, toDataUrl, closed } = setup();
    expect(await fetchDocumentPreview(deps, "identityCard", toDataUrl)).toBe(JPEG_DATA);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${BASE}/api/driver/documents/identityCard`, `GET ${READ}`]);
    expect(calls[0]?.headers.Authorization).toBe("Bearer tokSECRET");
    expect(calls[1]?.headers).toEqual({ "Cache-Control": "no-store" });
    expect(JSON.stringify(calls[1]?.headers)).not.toMatch(/authorization|bearer|tokSECRET/i);
    expect(closed.n).toBe(1);
  });
  it("URL de lecture hors bucket : refus, aucun téléchargement", async () => {
    const { calls, deps, toDataUrl } = setup({ readUrl: "https://storage.googleapis.com/autre/o?x=1" });
    await expect(fetchDocumentPreview(deps, "identityCard", toDataUrl)).rejects.toBeTruthy();
    expect(calls).toHaveLength(1);
  });
  it("échec réseau, fichier vide ou trop gros, résultat non image, conversion en échec : message générique, jamais l'URL", async () => {
    for (const o of [{ getOk: false }, { size: 0 }, { size: 10 * 1024 * 1024 + 1 }, { dataUri: "data:text/html;base64,AAA" }, { dataUri: 5 }, { convertThrows: true }]) {
      const { deps, toDataUrl, closed } = setup(o);
      const error = (await fetchDocumentPreview(deps, "identityCard", toDataUrl).catch((e: unknown) => e)) as Error;
      expect(error).toMatchObject({ code: "PREVIEW_FAILED", message: "Cet aperçu n'a pas pu être affiché. Réessayez." });
      expect(error.message).not.toMatch(/storage|Signature|http/i);
      expect(closed.n).toBeLessThanOrEqual(1);
    }
  });
});
