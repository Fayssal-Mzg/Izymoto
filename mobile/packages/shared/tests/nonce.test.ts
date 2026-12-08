import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAppleNonce, type NonceCrypto } from "../src/nonce";

const nodeCrypto: NonceCrypto = {
  getRandomBytes: (n) => new Uint8Array(randomBytes(n)),
  sha256Hex: async (value) => createHash("sha256").update(value).digest("hex"),
};

describe("createAppleNonce", () => {
  it("renvoie une valeur brute aléatoire de 64 caractères hexadécimaux", async () => {
    const { raw } = await createAppleNonce(nodeCrypto);
    expect(raw).toMatch(/^[0-9a-f]{64}$/);
  });

  it("l'empreinte envoyée à Apple est le SHA-256 de la valeur brute (jamais la valeur brute)", async () => {
    const { raw, hashed } = await createAppleNonce(nodeCrypto);
    expect(hashed).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(hashed).not.toBe(raw);
    expect(hashed).toMatch(/^[0-9a-f]{64}$/);
  });

  it("produit un nonce différent à chaque appel", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) seen.add((await createAppleNonce(nodeCrypto)).raw);
    expect(seen.size).toBe(20);
  });

  it("refuse un générateur qui ne fournit pas assez d'octets", async () => {
    const weak: NonceCrypto = { ...nodeCrypto, getRandomBytes: () => new Uint8Array(4) };
    await expect(createAppleNonce(weak)).rejects.toThrow();
  });
});
