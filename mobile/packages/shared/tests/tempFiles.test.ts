import { describe, expect, it } from "vitest";
import { isInAppCache, removeTempFiles, withTempCleanup } from "../src/tempFiles";

const CACHE = "file:///data/user/0/com.izymoto.chauffeur/cache/";
const IN = `${CACHE}ImageManipulator/abc.jpg`;

describe("isInAppCache", () => {
  it("accepte un fichier du cache, avec ou sans barre finale sur le cache", () => {
    expect(isInAppCache(IN, CACHE)).toBe(true);
    expect(isInAppCache(IN, CACHE.slice(0, -1))).toBe(true);
    expect(isInAppCache(`${CACHE}DocumentPicker/a%20b.pdf`, CACHE)).toBe(true);
  });
  it("refuse la galerie et tout ce qui est hors cache", () => {
    for (const u of [
      "content://media/external/images/media/42",
      "ph://ABC-123/L0/001",
      "file:///storage/emulated/0/DCIM/Camera/IMG_1.jpg",
      "file:///data/user/0/com.izymoto.chauffeur/files/x.jpg",
      "file:///data/user/0/com.izymoto.chauffeur/cache2/x.jpg",
      "file:///data/user/0/com.izymoto.chauffeur/cache",
      CACHE,
      "",
      "https://evil.example/cache/x",
    ]) expect(isInAppCache(u, CACHE)).toBe(false);
  });
  it("refuse les traversées et encodages détournés", () => {
    for (const u of [`${CACHE}../files/x.jpg`, `${CACHE}a/../../x`, `${CACHE}%2e%2e/x`, `${CACHE}%2E%2E%2Fx`, `${CACHE}a\\..\\x`, `${CACHE}./x`, `${CACHE}x?y`, `${CACHE}x#y`, `${CACHE}x\n`, `${CACHE}x%00.jpg`]) {
      expect(isInAppCache(u, CACHE)).toBe(false);
    }
  });
  it("types hostiles et cache invalide : refus", () => {
    for (const v of [null, undefined, 3, {}, []]) expect(isInAppCache(v, CACHE)).toBe(false);
    for (const c of ["", "/cache/", null, undefined, "content://x/"]) expect(isInAppCache(IN, c)).toBe(false);
  });
});

describe("removeTempFiles", () => {
  it("supprime les fichiers du cache une seule fois, ignore les autres", async () => {
    const removed: string[] = [];
    const n = await removeTempFiles([IN, IN, "content://media/1", "file:///storage/emulated/0/DCIM/a.jpg", null, undefined], CACHE, (u) => void removed.push(u));
    expect(removed).toEqual([IN]);
    expect(n).toBe(1);
  });
  it("une suppression qui échoue (absent, verrouillé) ne lève jamais et n'arrête pas les suivantes", async () => {
    const removed: string[] = [];
    await expect(
      removeTempFiles([IN, `${CACHE}b.pdf`], CACHE, (u) => {
        if (u === IN) throw new Error("absent");
        removed.push(u);
      })
    ).resolves.toBe(2);
    expect(removed).toEqual([`${CACHE}b.pdf`]);
    await expect(removeTempFiles([IN], CACHE, async () => Promise.reject(new Error("x")))).resolves.toBe(1);
  });
});

describe("withTempCleanup", () => {
  const files = [IN, `${CACHE}ImagePicker/orig.jpg`, "content://media/external/images/media/9"];

  it("nettoyage après un envoi réussi, résultat inchangé", async () => {
    const removed: string[] = [];
    await expect(withTempCleanup(files, CACHE, (u) => void removed.push(u), async () => "ok")).resolves.toBe("ok");
    expect(removed).toEqual([IN, `${CACHE}ImagePicker/orig.jpg`]);
  });
  it("nettoyage après un échec définitif, erreur d'origine conservée", async () => {
    const removed: string[] = [];
    const failure = new Error("Échec de l'envoi");
    await expect(withTempCleanup(files, CACHE, (u) => void removed.push(u), async () => Promise.reject(failure))).rejects.toBe(failure);
    expect(removed).toHaveLength(2);
  });
  it("l'effacement se fait après l'envoi, jamais avant", async () => {
    const order: string[] = [];
    await withTempCleanup([IN], CACHE, () => void order.push("remove"), async () => void order.push("upload"));
    expect(order).toEqual(["upload", "remove"]);
  });
  it("un effacement qui échoue ne masque ni le succès ni l'erreur de l'envoi", async () => {
    const boom = () => {
      throw new Error("EPERM");
    };
    await expect(withTempCleanup([IN], CACHE, boom, async () => 1)).resolves.toBe(1);
    const failure = new Error("envoi");
    await expect(withTempCleanup([IN], CACHE, boom, async () => Promise.reject(failure))).rejects.toBe(failure);
  });
  it("jamais de suppression d'un fichier hors cache, même si l'envoi échoue", async () => {
    const removed: string[] = [];
    await withTempCleanup(["content://media/1", "file:///storage/emulated/0/DCIM/a.jpg", `${CACHE}../x`], CACHE, (u) => void removed.push(u), async () => 0);
    expect(removed).toEqual([]);
  });
});
