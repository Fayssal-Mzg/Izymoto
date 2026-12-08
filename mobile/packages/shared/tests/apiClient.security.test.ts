import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiPost, buildApiRequest, type FetchLike } from "../src/apiClient";

const BASE = "https://izymoto.com";

const reply = (status: number, body: unknown | (() => never)): FetchLike => async () => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => (typeof body === "function" ? (body as () => never)() : body),
});

describe("buildApiRequest — jeton et corps", () => {
  it("Authorization: Bearer <jeton> exact, aucune autre en-tête d'identité", () => {
    const { init } = buildApiRequest(BASE, "/api/push/register", "jeton.abc-123", { app: "chauffeur" });
    expect(init.headers.Authorization).toBe("Bearer jeton.abc-123");
    expect(Object.keys(init.headers).sort()).toEqual(["Authorization", "Content-Type"]);
  });

  it("le jeton ne figure jamais dans l'URL ni dans le corps", () => {
    const { url, init } = buildApiRequest(BASE, "/api/account/delete", "SECRET-TOKEN", { appleRevocation: "ok" });
    expect(url).not.toContain("SECRET-TOKEN");
    expect(init.body ?? "").not.toContain("SECRET-TOKEN");
  });

  it("construit le corps tel que donné : pas d'uid ajouté par le client", () => {
    const { init } = buildApiRequest(BASE, "/api/push/register", "t", { token: "ExponentPushToken[x]", app: "chauffeur" });
    const body = JSON.parse(init.body ?? "{}");
    for (const k of ["uid", "userId", "user", "email", "amount", "price", "role", "companyId"]) expect(body).not.toHaveProperty(k);
  });

  it("chemins d'API invalides refusés", () => {
    for (const p of ["api/x", "/api", "/api/", "/api/x?a=b", "/api/x#a", "/api/../x", "/api/x y", "//api/x", "/api/x\n", "http://evil.com/api/x", "/api/é"]) {
      expect(() => buildApiRequest(BASE, p, "t")).toThrow();
    }
  });

  it("URL de base : refuse http hors dev, chemin, identifiants, port inattendu en https non-localhost accepté seulement sans chemin", () => {
    for (const b of ["http://izymoto.com", "https://izymoto.com/x", "ftp://izymoto.com", "izymoto.com", "https://", "https://user@izymoto.com/a", " "]) {
      expect(() => buildApiRequest(b, "/api/x", "t")).toThrow();
    }
  });
});

describe("apiPost — réponses d'erreur traduites sans planter", () => {
  it("401 : ApiError avec statut et message du serveur", async () => {
    const e = await apiPost(BASE, "/api/push/register", "t", {}, reply(401, { error: "Non authentifié" })).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(401);
    expect(e.message).toBe("Non authentifié");
  });

  it("409 : message du serveur et code conservés", async () => {
    const e = await apiPost(BASE, "/api/account/delete", "t", undefined, reply(409, { error: "Course en cours", code: "X" })).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect([e.status, e.code, e.message]).toEqual([409, "X", "Course en cours"]);
  });

  it("500 avec corps vide, non-JSON, null, tableau, chaîne : message par défaut, pas d'exception brute", async () => {
    for (const body of [{}, [], "oops", 42, { error: 5 }, { error: "" }, { error: { a: 1 } }, { code: 5 }]) {
      const e = await apiPost(BASE, "/api/push/register", "t", {}, reply(500, body as unknown)).catch((x) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect(e.status).toBe(500);
      expect(e.message).toMatch(/n'a pas pu aboutir/);
      expect(e.code).toBeUndefined();
    }
    const e = await apiPost(BASE, "/api/push/register", "t", {}, reply(500, () => { throw new SyntaxError("x"); })).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
  });

  it("500 dont le corps JSON est « null » (proxy, passerelle) : ApiError, pas TypeError", async () => {
    const e = await apiPost(BASE, "/api/push/register", "t", {}, reply(500, null)).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(500);
  });

  it("corps JSON null sur un succès : ne plante pas à la lecture", async () => {
    await expect(apiPost(BASE, "/api/push/register", "t", {}, reply(200, null))).resolves.toBeDefined();
  });

  it("403 et 429 sont aussi traduits", async () => {
    for (const s of [403, 404, 429, 502, 503]) {
      const e = await apiPost(BASE, "/api/push/register", "t", {}, reply(s, {})).catch((x) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect(e.status).toBe(s);
    }
  });

  it("une erreur réseau remonte telle quelle (à traiter par l'appelant)", async () => {
    const down: FetchLike = async () => { throw new TypeError("Network request failed"); };
    await expect(apiPost(BASE, "/api/push/register", "t", {}, down)).rejects.toThrow("Network request failed");
  });
});

describe("deleteAccountOnServer — appleRevocation et uid", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function run(arg: unknown) {
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://izymoto.com");
    vi.resetModules();
    const calls: { url: string; init: { headers: Record<string, string>; body?: string } }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string>; body?: string }) => {
      calls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({}) };
    });
    const { deleteAccountOnServer } = await import("../src/account");
    const user = { uid: "UID-A-NE-PAS-ENVOYER", getIdToken: async () => "tok-frais" };
    await deleteAccountOnServer(user as never, arg as never);
    return calls;
  }

  it("sans argument : pas de corps, jeton frais en Bearer, uid absent", async () => {
    const [c] = await run(undefined);
    expect(c!.url).toBe("https://izymoto.com/api/account/delete");
    expect(c!.init.headers.Authorization).toBe("Bearer tok-frais");
    expect(c!.init.body).toBeUndefined();
    expect(JSON.stringify(c)).not.toContain("UID-A-NE-PAS-ENVOYER");
  });

  it("« ok » et « failed » sont transmis, uniquement dans { appleRevocation }", async () => {
    for (const v of ["ok", "failed"]) {
      const [c] = await run(v);
      expect(JSON.parse(c!.init.body ?? "")).toEqual({ appleRevocation: v });
      expect(JSON.stringify(c)).not.toContain("UID-A-NE-PAS-ENVOYER");
    }
  });
});
