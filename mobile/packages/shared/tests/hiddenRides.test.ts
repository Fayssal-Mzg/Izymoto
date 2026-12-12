import { describe, expect, it } from "vitest";
import { filterHidden, HIDDEN_MAX_ENTRIES, HIDDEN_PARSE_MAX, hideRide, parseHidden, purgeHidden } from "../src/hiddenRides";

describe("offres masquées (local)", () => {
  it("masquer puis filtrer", () => {
    const hidden = hideRide({}, "abc", 1000);
    expect(hidden).toEqual({ abc: 1000 });
    expect(filterHidden([{ id: "abc" }, { id: "def" }], hidden)).toEqual([{ id: "def" }]);
  });

  it("identifiant invalide : ignoré", () => {
    expect(hideRide({}, "../etc/passwd")).toEqual({});
    expect(hideRide({}, "")).toEqual({});
  });

  it("purge : seules les offres encore dans le pool restent masquées", () => {
    const hidden = { a: 1, b: 2, c: 3 };
    expect(purgeHidden(hidden, ["b", "z"])).toEqual({ b: 2 });
    expect(purgeHidden(hidden, [])).toEqual({});
  });

  it("lecture tolérante du stockage", () => {
    expect(parseHidden(null)).toEqual({});
    expect(parseHidden("pas du json")).toEqual({});
    expect(parseHidden("[1,2]")).toEqual({});
    expect(parseHidden('{"ok1":5,"mauvais id":6,"x":"y"}')).toEqual({ ok1: 5 });
  });

  it("plafond : on garde les plus récents", () => {
    let hidden = {};
    for (let i = 0; i < HIDDEN_MAX_ENTRIES + 10; i += 1) hidden = hideRide(hidden, `id${i}`, i);
    expect(Object.keys(hidden)).toHaveLength(HIDDEN_MAX_ENTRIES);
    expect(hidden).toHaveProperty(`id${HIDDEN_MAX_ENTRIES + 9}`);
    expect(hidden).not.toHaveProperty("id0");
  });
});

describe("durcissement du stockage", () => {
  it("lecture plafonnée à 500 entrées, les plus récentes", () => {
    const big: Record<string, number> = {};
    for (let i = 0; i < 2000; i += 1) big[`id${i}`] = i;
    const out = parseHidden(JSON.stringify(big));
    expect(Object.keys(out)).toHaveLength(HIDDEN_PARSE_MAX);
    expect(out).toHaveProperty("id1999");
    expect(out).not.toHaveProperty("id1499");
  });
  it("noms hérités du prototype : jamais masqués", () => {
    expect(filterHidden([{ id: "constructor" }, { id: "toString" }, { id: "__proto__" }], {})).toHaveLength(3);
  });
});
