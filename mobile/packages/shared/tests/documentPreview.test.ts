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

describe("fetchDocumentPreview", () => {
  it("télécharge l'URL signée SANS jeton, en mémoire, et rend une data URI ; Blob libéré", async () => {
    const { calls, deps, toDataUrl, closed } = setup();
    expect(await fetchDocumentPreview(deps, "identityCard", toDataUrl)).toBe(JPEG_DATA);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${BASE}/api/driver/documents/identityCard`, `GET ${READ}`]);
    expect(calls[0]?.headers.Authorization).toBe("Bearer tokSECRET");
    expect(calls[1]?.headers).toEqual({});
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
