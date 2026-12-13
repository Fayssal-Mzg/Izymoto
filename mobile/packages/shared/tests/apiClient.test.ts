import { describe, expect, it } from "vitest";
import { ApiError, apiPost, apiRequest, buildApiRequest, normalizeBaseUrl, type FetchLike } from "../src/apiClient";

const BASE = "https://izymoto.com";

describe("normalizeBaseUrl", () => {
  it("accepte https et retire les barres finales", () => {
    expect(normalizeBaseUrl("https://izymoto.com/")).toBe(BASE);
    expect(normalizeBaseUrl("https://staging.izymoto.com")).toBe("https://staging.izymoto.com");
  });
  it("accepte http seulement vers la machine de développement", () => {
    expect(normalizeBaseUrl("http://localhost:3000")).toBe("http://localhost:3000");
    expect(() => normalizeBaseUrl("http://izymoto.com")).toThrow();
  });
  it("refuse une URL absente ou avec chemin", () => {
    expect(() => normalizeBaseUrl(undefined)).toThrow();
    expect(() => normalizeBaseUrl("")).toThrow();
    expect(() => normalizeBaseUrl("https://izymoto.com/api")).toThrow();
  });
});

describe("buildApiRequest", () => {
  it("porte le jeton en Bearer et utilise POST", () => {
    const { url, init } = buildApiRequest(BASE, "/api/push/unregister", "tok123", { token: "ExponentPushToken[abc12345]" });
    expect(url).toBe("https://izymoto.com/api/push/unregister");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer tok123");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body ?? "")).toEqual({ token: "ExponentPushToken[abc12345]" });
  });

  it("n'envoie ni corps ni type de contenu quand il n'y a rien à dire", () => {
    const { init } = buildApiRequest(BASE, "/api/account/delete", "tok123");
    expect(init.body).toBeUndefined();
    expect(init.headers["Content-Type"]).toBeUndefined();
    expect(init.headers.Authorization).toBe("Bearer tok123");
  });

  it("refuse un jeton vide et un chemin hors /api", () => {
    expect(() => buildApiRequest(BASE, "/api/push/register", "")).toThrow();
    expect(() => buildApiRequest(BASE, "/autre", "tok")).toThrow();
    expect(() => buildApiRequest(BASE, "/api/../admin", "tok")).toThrow();
    expect(() => buildApiRequest(BASE, "https://evil.example/api/x", "tok")).toThrow();
  });
});

describe("apiPost", () => {
  const reply = (status: number, body: unknown): FetchLike => async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  it("renvoie la réponse du serveur", async () => {
    await expect(apiPost(BASE, "/api/push/register", "t", { a: 1 }, reply(200, { registered: true }))).resolves.toEqual({ registered: true });
  });

  it("reprend tel quel le message du serveur (409) et le code", async () => {
    const message = "Suppression impossible : une course est en cours.";
    const error = await apiPost(BASE, "/api/account/delete", "t", undefined, reply(409, { error: message, code: "ACTIVE_RIDE" })).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(409);
    expect(error.code).toBe("ACTIVE_RIDE");
    expect(error.message).toBe(message);
  });

  it("donne un message par défaut quand la réponse n'est pas du JSON", async () => {
    const failing: FetchLike = async () => ({ ok: false, status: 500, json: async () => { throw new Error("pas du JSON"); } });
    const error = await apiPost(BASE, "/api/push/register", "t", {}, failing).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toMatch(/n'a pas pu aboutir/);
  });

  it("transmet la requête construite (jeton + URL) à fetch", async () => {
    let seen: { url: string; headers: Record<string, string> } | null = null;
    const spy: FetchLike = async (url, init) => {
      seen = { url, headers: init.headers };
      return { ok: true, status: 200, json: async () => ({}) };
    };
    await apiPost(BASE, "/api/push/register", "abc", { app: "chauffeur" }, spy);
    expect(seen).toEqual({ url: "https://izymoto.com/api/push/register", headers: expect.objectContaining({ Authorization: "Bearer abc" }) });
  });
});

describe("apiRequest : GET et DELETE (lot M3c)", () => {
  const spy = () => {
    const seen: { url: string; init: { method: string; headers: Record<string, string>; body?: string } }[] = [];
    const impl: FetchLike = async (url, init) => {
      seen.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ url: "https://storage.googleapis.com/b/o" }) };
    };
    return { seen, impl };
  };

  it("GET : méthode GET, jeton, jamais de corps ni de Content-Type (même si un corps est passé)", async () => {
    const { seen, impl } = spy();
    await apiRequest(BASE, "GET", "/api/driver/documents/rib", "tok", { kind: "rib" }, impl);
    expect(seen[0]?.url).toBe("https://izymoto.com/api/driver/documents/rib");
    expect(seen[0]?.init.method).toBe("GET");
    expect(seen[0]?.init.headers).toEqual({ Authorization: "Bearer tok" });
    expect(seen[0]?.init.body).toBeUndefined();
  });

  it("DELETE : méthode DELETE, jeton, corps JSON", async () => {
    const { seen, impl } = spy();
    await apiRequest(BASE, "DELETE", "/api/driver/documents", "tok", { kind: "rib" }, impl);
    expect(seen[0]?.init.method).toBe("DELETE");
    expect(seen[0]?.init.headers.Authorization).toBe("Bearer tok");
    expect(seen[0]?.init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(seen[0]?.init.body ?? "")).toEqual({ kind: "rib" });
  });

  it("apiPost reste en POST ; chemin et jeton toujours exigés", async () => {
    const { seen, impl } = spy();
    await apiPost(BASE, "/api/driver/availability", "tok", { availability: "online" }, impl);
    expect(seen[0]?.init.method).toBe("POST");
    await expect(apiRequest(BASE, "GET", "/api/../x", "tok", undefined, impl)).rejects.toThrow();
    await expect(apiRequest(BASE, "DELETE", "/api/driver/documents", "", undefined, impl)).rejects.toThrow();
    expect(seen).toHaveLength(1);
  });

  it("les erreurs gardent statut et code", async () => {
    const failing: FetchLike = async () => ({ ok: false, status: 409, json: async () => ({ error: "x", code: "DOC_LOCKED" }) });
    const error = await apiRequest(BASE, "DELETE", "/api/driver/documents", "t", { kind: "rib" }, failing).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect([error.status, error.code]).toEqual([409, "DOC_LOCKED"]);
  });
});
