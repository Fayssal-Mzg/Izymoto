import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Firestore simulé : on capture les écoutes et on rejoue des instantanés.
const state = vi.hoisted(() => ({
  handlers: [] as { next: (snap: unknown) => void; error: (e: unknown) => void }[],
  paths: [] as unknown[],
}));
vi.mock("firebase/firestore", () => ({
  collection: vi.fn(),
  doc: vi.fn((_db: unknown, ...path: string[]) => {
    state.paths.push(path);
    return { path };
  }),
  onSnapshot: vi.fn((_ref: unknown, next: (s: unknown) => void, error: (e: unknown) => void) => {
    state.handlers.push({ next, error });
    return () => undefined;
  }),
  orderBy: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
}));
vi.mock("../src/firebase", () => ({ getFirebaseDb: () => ({}) }));

import { subscribeDriverPayoutAccount } from "../src/liveData";
import { parseDeepLink, pathFromNotificationData } from "../src/deepLinks";

const FULL = "FR7630006000011234567890189";
const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), "utf8");

describe("subscribeDriverPayoutAccount (Firestore simulé)", () => {
  beforeEach(() => {
    state.handlers.length = 0;
    state.paths.length = 0;
  });

  it("lit drivers/{uid} et ne transmet que { ibanMasked }", () => {
    const received: unknown[] = [];
    subscribeDriverPayoutAccount("uid1", (a) => received.push(a), () => undefined);
    expect(state.paths).toEqual([["drivers", "uid1"]]);
    state.handlers[0]!.next({ data: () => ({ bank: { iban: FULL, holder: "Jean Dupont" }, name: "Jean", phone: "+33600000000" }) });
    expect(received).toEqual([{ ibanMasked: "FR76 •••• 0189" }]);
    expect(Object.keys(received[0] as object)).toEqual(["ibanMasked"]);
    expect(JSON.stringify(received)).not.toContain(FULL);
    expect(JSON.stringify(received)).not.toContain("Dupont");
  });

  it("fiche absente ou sans IBAN : ibanMasked null", () => {
    const received: unknown[] = [];
    subscribeDriverPayoutAccount("uid1", (a) => received.push(a), () => undefined);
    state.handlers[0]!.next({ data: () => undefined });
    state.handlers[0]!.next({ data: () => ({ bank: {} }) });
    expect(received).toEqual([{ ibanMasked: null }, { ibanMasked: null }]);
  });

  it("erreur : seul le code est transmis, jamais l'objet du SDK ni l'IBAN", () => {
    const errors: unknown[] = [];
    subscribeDriverPayoutAccount("uid1", () => undefined, (e) => errors.push(e));
    state.handlers[0]!.error({ code: "permission-denied", message: `x ${FULL}`, stack: FULL });
    state.handlers[0]!.error(null);
    expect(errors).toEqual([{ code: "permission-denied" }, { code: "unknown" }]);
    expect(JSON.stringify(errors)).not.toContain(FULL);
  });
});

describe("accès à l'écran gains", () => {
  it("réservé aux comptes actifs : déclaré dans le bloc kind === \"active\" de _layout, nulle part ailleurs", () => {
    const layout = read("../../../apps/chauffeur/app/_layout.tsx");
    expect(layout.match(/name="gains"/g)).toHaveLength(1);
    const blocks = [...layout.matchAll(/<Stack\.Protected guard=\{([^}]*)\}>([\s\S]*?)<\/Stack\.Protected>/g)];
    const owner = blocks.filter((b) => b[2]!.includes('name="gains"'));
    expect(owner).toHaveLength(1);
    expect(owner[0]![1]!.trim()).toBe('kind === "active"');
  });

  it("aucun lien profond ni notification n'ouvre « gains »", () => {
    const inputs = [
      "izymoto-chauffeur://gains",
      "izymoto-chauffeur:///gains",
      "izymoto-chauffeur://chauffeur/gains",
      "https://izymoto.com/chauffeur/gains",
      "https://izymoto.com/gains",
      "/gains",
      "/chauffeur/gains",
      "/gains/",
      "izymoto-chauffeur://gains?periode=mois",
      "izymoto-chauffeur://gains#x",
      "izymoto-chauffeur://GAINS",
      "izymoto-chauffeur://%67ains",
    ];
    for (const url of inputs) expect(parseDeepLink(url), url).toBe("/");
    // « gains » n'est qu'un identifiant de course pour la route existante /course/<id> : jamais l'écran gains.
    expect(parseDeepLink("izymoto-chauffeur://mes-courses/gains")).toBe("/course/gains");
    for (const data of [{ path: "/gains" }, { url: "izymoto-chauffeur://gains" }, { screen: "gains" }, { type: "gains" }]) {
      expect(pathFromNotificationData(data)).not.toMatch(/gains/);
    }
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === "tests") return [];
    const full = join(dir, name);
    return statSync(full).isDirectory() ? sources(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("garde-fous statiques (lecture seule, pas d'IBAN hors de la fonction d'écoute)", () => {
  const files = [...sources(resolve(here, "../src")), ...sources(resolve(here, "../../../apps/chauffeur/app")), ...sources(resolve(here, "../../../apps/chauffeur/src"))];

  it("aucune écriture Firestore dans les fichiers du lot (écran, hooks, écoutes, calculs)", () => {
    // Le partage de position (lot M3b, src/location) écrit selon ses propres règles : hors de ce lot.
    const scope = files.filter((f) => /(gains\.tsx|hooks\.ts|liveData\.ts|earnings\.ts)$/.test(f));
    expect(scope).toHaveLength(4);
    for (const file of scope) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/\b(setDoc|addDoc|updateDoc|deleteDoc|writeBatch|runTransaction)\s*\(/);
    }
  });

  it("l'IBAN complet n'est lu que par earnings.ts ; l'écran et les hooks n'y touchent pas", () => {
    const touching = files.filter((f) => /\biban\b|\bbank\b/.test(readFileSync(f, "utf8").replace(/ibanMasked/g, "")));
    expect(touching.map((f) => f.replace(/\\/g, "/").split("/").slice(-1)[0]!).sort()).toEqual(["earnings.ts"]);
  });

  it("aucun journal ni champ de saisie dans l'écran gains", () => {
    const screen = read("../../../apps/chauffeur/app/gains.tsx");
    expect(screen).not.toMatch(/console\.|<Field|TextInput/);
  });
});
