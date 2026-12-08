import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRevocationRequest, revokeAppleCode, REVOKE_TOKEN_ENDPOINT, type RevocationFetch } from "../src/appleRevocation";

const KEY = "api-key-123";
const CODE = "c1234.apple.code.SECRET";
const ID_TOKEN = "eyJ.firebase.ID-TOKEN-SECRET";

afterEach(() => vi.restoreAllMocks());

const recorder = (status: number) => {
  const calls: { url: string; init: Parameters<RevocationFetch>[1] }[] = [];
  const fetchImpl: RevocationFetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status };
  };
  return { calls, fetchImpl };
};

describe("revokeAppleCode — requête", () => {
  it("POST sur l'hôte identitytoolkit.googleapis.com en HTTPS, clé en paramètre", async () => {
    const { calls, fetchImpl } = recorder(200);
    expect(await revokeAppleCode(CODE, ID_TOKEN, { apiKey: KEY, fetchImpl })).toBe("ok");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://identitytoolkit.googleapis.com/v2/accounts:revokeToken?key=${KEY}`);
    expect(new URL(calls[0]!.url).host).toBe("identitytoolkit.googleapis.com");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("identifiant iOS fourni → en-tête X-Ios-Bundle-Identifier, rien d'autre ne change", async () => {
    const { calls, fetchImpl } = recorder(200);
    await revokeAppleCode(CODE, ID_TOKEN, { apiKey: KEY, iosBundleId: "com.izymoto.chauffeur", fetchImpl });
    expect(calls[0]!.init.headers).toEqual({
      "Content-Type": "application/json",
      "X-Ios-Bundle-Identifier": "com.izymoto.chauffeur",
    });
  });

  it("corps exact : providerId, tokenType CODE, token, idToken — aucun uid ni autre champ", () => {
    const { body } = buildRevocationRequest(KEY, CODE, ID_TOKEN);
    expect(JSON.parse(body)).toEqual({ providerId: "apple.com", tokenType: "CODE", token: CODE, idToken: ID_TOKEN });
    for (const k of ["uid", "userId", "email", "tenantId"]) expect(JSON.parse(body)).not.toHaveProperty(k);
  });

  it("encode la clé d'API dans l'URL et ne change jamais d'hôte", () => {
    const { url } = buildRevocationRequest("a&b=c/../x", CODE, ID_TOKEN);
    expect(url.startsWith(`${REVOKE_TOKEN_ENDPOINT}?key=`)).toBe(true);
    expect(new URL(url).host).toBe("identitytoolkit.googleapis.com");
    expect(new URL(url).searchParams.get("key")).toBe("a&b=c/../x");
  });

  it("le code et le jeton ne figurent pas dans l'URL", () => {
    const { url } = buildRevocationRequest(KEY, CODE, ID_TOKEN);
    expect(url).not.toContain(CODE);
    expect(url).not.toContain(ID_TOKEN);
  });
});

describe("revokeAppleCode — résultat", () => {
  it("2xx -> ok", async () => {
    for (const s of [200, 204]) expect(await revokeAppleCode(CODE, ID_TOKEN, { apiKey: KEY, fetchImpl: recorder(s).fetchImpl })).toBe("ok");
  });

  it("4xx et 5xx -> failed", async () => {
    for (const s of [400, 401, 403, 404, 429, 500, 503]) {
      expect(await revokeAppleCode(CODE, ID_TOKEN, { apiKey: KEY, fetchImpl: recorder(s).fetchImpl }), String(s)).toBe("failed");
    }
  });

  it("erreur réseau, délai dépassé ou réponse illisible -> failed, sans exception", async () => {
    const network: RevocationFetch = async () => { throw new TypeError("Network request failed"); };
    const garbage = (async () => "pas une réponse") as unknown as RevocationFetch;
    const empty = (async () => null) as unknown as RevocationFetch;
    for (const fetchImpl of [network, garbage, empty]) {
      expect(await revokeAppleCode(CODE, ID_TOKEN, { apiKey: KEY, fetchImpl })).toBe("failed");
    }
  });

  it("délai dépassé : la requête est annulée -> failed", async () => {
    const hang: RevocationFetch = (_u, init) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("abort"))));
    expect(await revokeAppleCode(CODE, ID_TOKEN, { apiKey: KEY, fetchImpl: hang, timeoutMs: 20 })).toBe("failed");
  });

  it("clé d'API absente, code ou jeton absent -> failed, aucun appel réseau", async () => {
    const { calls, fetchImpl } = recorder(200);
    expect(await revokeAppleCode(CODE, ID_TOKEN, { apiKey: undefined, fetchImpl })).toBe("failed");
    expect(await revokeAppleCode(CODE, ID_TOKEN, { apiKey: "", fetchImpl })).toBe("failed");
    expect(await revokeAppleCode(null, ID_TOKEN, { apiKey: KEY, fetchImpl })).toBe("failed");
    expect(await revokeAppleCode(CODE, null, { apiKey: KEY, fetchImpl })).toBe("failed");
    expect(calls).toHaveLength(0);
  });
});

describe("revokeAppleCode — confidentialité", () => {
  it("ne journalise ni le code ni le jeton (succès comme échec)", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    await revokeAppleCode(CODE, ID_TOKEN, { apiKey: KEY, fetchImpl: recorder(200).fetchImpl });
    await revokeAppleCode(CODE, ID_TOKEN, { apiKey: KEY, fetchImpl: recorder(500).fetchImpl });
    await revokeAppleCode(CODE, ID_TOKEN, { apiKey: KEY, fetchImpl: async () => { throw new Error(`échec ${CODE} ${ID_TOKEN}`); } });
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(logged).not.toContain(CODE);
    expect(logged).not.toContain(ID_TOKEN);
    expect(spies.every((s) => s.mock.calls.length === 0)).toBe(true);
  });
});
