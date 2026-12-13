// QA du lot M3e : fuseaux horaires réels, paiements exclus, valeurs extrêmes, IBAN Unicode.
// Le fuseau est fixé AVANT tout calcul de date (Node relit process.env.TZ) puis restauré.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { earningsFor, maskIban, periodBounds, spokenEuros } from "../src/earnings";
import type { HistoryRide } from "../src/rides";

function ride(over: Partial<HistoryRide>): HistoryRide {
  return {
    id: "r",
    reservationId: "R1",
    status: "completed",
    departZone: "Paris 8e",
    arriveeZone: "CDG",
    prix: 100,
    driverShareCents: 8000,
    paymentStatus: "captured",
    reservationDate: new Date("2026-12-09T10:00:00Z"),
    createdAt: new Date("2026-12-01T10:00:00Z"),
    ...over,
  } as HistoryRide;
}

const originalTz = process.env.TZ;
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe.each(["Europe/Paris", "America/Los_Angeles", "Pacific/Kiritimati"])("fuseau %s : bornes sur instants UTC", (tz) => {
  beforeAll(() => {
    process.env.TZ = tz;
  });

  it("le fuseau demandé est bien appliqué (sinon le test ne prouve rien)", () => {
    const off = (iso: string) => new Date(iso).getTimezoneOffset();
    if (tz === "Europe/Paris") {
      expect(off("2026-01-15T12:00:00Z")).toBe(-60);
      expect(off("2026-07-15T12:00:00Z")).toBe(-120);
    } else if (tz === "America/Los_Angeles") {
      expect(off("2026-01-15T12:00:00Z")).toBe(480);
    } else {
      expect(off("2026-01-15T12:00:00Z")).toBe(-840);
    }
  });

  it("la semaine commence à minuit LOCAL, dure 7 jours calendaires même à un changement d'heure", () => {
    for (const iso of ["2026-03-29T12:00:00Z", "2026-10-25T12:00:00Z", "2026-03-08T20:00:00Z", "2026-11-01T20:00:00Z"]) {
      const b = periodBounds("week", 0, new Date(iso));
      expect(b.start.getDay()).toBe(1);
      expect([b.start.getHours(), b.start.getMinutes(), b.end.getHours(), b.end.getMinutes()]).toEqual([0, 0, 0, 0]);
      expect(b.end.getDay()).toBe(1);
      expect(new Date(iso).getTime()).toBeGreaterThanOrEqual(b.start.getTime());
      expect(new Date(iso).getTime()).toBeLessThan(b.end.getTime());
    }
  });
});

describe("Europe/Paris : courses à la frontière (instants UTC)", () => {
  beforeAll(() => {
    process.env.TZ = "Europe/Paris";
  });
  const at = (iso: string, id: string, share = 100) => ride({ id, reservationDate: new Date(iso), driverShareCents: share });

  it("fin d'heure d'hiver (25/10/2026) : la semaine du 19 au 25 dure 169 h, minuit Paris est la frontière", () => {
    const b = periodBounds("week", 0, new Date("2026-10-22T10:00:00Z"));
    expect(b.label).toBe("Semaine du 19 au 25 oct. 2026");
    expect(b.start.toISOString()).toBe("2026-10-18T22:00:00.000Z"); // lundi 19 00:00 CEST
    expect(b.end.toISOString()).toBe("2026-10-25T23:00:00.000Z"); // lundi 26 00:00 CET
    expect((b.end.getTime() - b.start.getTime()) / 3_600_000).toBe(169);
    const e = earningsFor(
      [
        at("2026-10-18T21:59:59Z", "avant"), // dimanche 18, 23:59:59 Paris : semaine précédente
        at("2026-10-18T22:00:00Z", "debut"), // lundi 19, 00:00 Paris : dedans
        at("2026-10-25T22:59:59Z", "fin"), // dimanche 25, 23:59:59 Paris : dedans
        at("2026-10-25T23:00:00Z", "suivante"), // lundi 26, 00:00 Paris : dehors
      ],
      b
    );
    expect(e.counted.map((l) => l.ride.id).sort()).toEqual(["debut", "fin"]);
  });

  it("début d'heure d'été (29/03/2026) : la semaine du 23 au 29 dure 167 h", () => {
    const b = periodBounds("week", 0, new Date("2026-03-27T10:00:00Z"));
    expect(b.start.toISOString()).toBe("2026-03-22T23:00:00.000Z");
    expect(b.end.toISOString()).toBe("2026-03-29T22:00:00.000Z");
    expect((b.end.getTime() - b.start.getTime()) / 3_600_000).toBe(167);
    const e = earningsFor([at("2026-03-29T21:59:59Z", "in"), at("2026-03-29T22:00:00Z", "out")], b);
    expect(e.counted.map((l) => l.ride.id)).toEqual(["in"]);
  });

  it("nuit du 31 déc. au 1er janv. : course à 23:30 Paris (22:30Z) = décembre, 00:30 Paris (23:30Z) = janvier", () => {
    const dec = periodBounds("month", 0, new Date("2026-12-15T12:00:00Z"));
    const jan = periodBounds("month", 0, new Date("2027-01-15T12:00:00Z"));
    const rides = [at("2026-12-31T22:30:00Z", "dec"), at("2026-12-31T23:30:00Z", "jan")];
    expect(earningsFor(rides, dec).counted.map((l) => l.ride.id)).toEqual(["dec"]);
    expect(earningsFor(rides, jan).counted.map((l) => l.ride.id)).toEqual(["jan"]);
  });

  it("mois d'octobre 2026 (745 h) : bornes et aucune course comptée deux fois entre deux mois voisins", () => {
    const oct = periodBounds("month", 0, new Date("2026-10-15T12:00:00Z"));
    const nov = periodBounds("month", 0, new Date("2026-11-15T12:00:00Z"));
    expect(oct.end.getTime()).toBe(nov.start.getTime());
    expect((oct.end.getTime() - oct.start.getTime()) / 3_600_000).toBe(745);
    const r = at("2026-10-31T23:00:00Z", "x"); // 1er novembre 00:00 Paris
    expect(earningsFor([r], oct).countedRides).toBe(0);
    expect(earningsFor([r], nov).countedRides).toBe(1);
  });

  it("semaines consécutives : chaque course tombe dans exactement une semaine", () => {
    const now = new Date("2026-10-30T10:00:00Z");
    const rides = Array.from({ length: 24 * 28 }, (_, i) => at(new Date(Date.parse("2026-10-05T00:00:00Z") + i * 3_600_000).toISOString(), `h${i}`));
    let total = 0;
    for (let off = 0; off >= -5; off--) total += earningsFor(rides, periodBounds("week", off, now)).countedRides;
    const first = periodBounds("week", -5, now).start.getTime();
    const last = periodBounds("week", 0, now).end.getTime();
    expect(total).toBe(rides.filter((r) => r.reservationDate!.getTime() >= first && r.reservationDate!.getTime() < last).length);
  });
});

describe("paiement exclu et statuts", () => {
  beforeAll(() => {
    process.env.TZ = originalTz ?? "UTC";
  });
  const week = () => periodBounds("week", 0, new Date("2026-12-10T12:00:00Z"));

  it("statut completed avec paiement failed ou released : listé « notCounted », jamais dans le total", () => {
    const e = earningsFor(
      [
        ride({ id: "f", status: "completed", paymentStatus: "failed", driverShareCents: 8000 }),
        ride({ id: "rl", status: "completed", paymentStatus: "released", driverShareCents: 9000 }),
        ride({ id: "ok", status: "completed", paymentStatus: "captured", driverShareCents: 100 }),
      ],
      week()
    );
    expect(e.totalCents).toBe(100);
    expect(e.collectedCents).toBe(100);
    expect(e.pendingCents).toBe(0);
    expect(e.countedRides).toBe(1);
    expect(e.counted.filter((l) => l.state === "notCounted").map((l) => l.ride.id).sort()).toEqual(["f", "rl"]);
  });

  it("paiement exclu ET part illisible : notCounted prime (jamais « montant indisponible »)", () => {
    const e = earningsFor([ride({ paymentStatus: "failed", driverShareCents: null })], week());
    expect(e.counted[0]!.state).toBe("notCounted");
    expect(e.totalCents).toBe(0);
  });

  it("casse et variantes de statut : strictement égalité exacte (« Completed », « completed » + espace non comptés)", () => {
    const e = earningsFor(
      [ride({ id: "a", status: "Completed" }), ride({ id: "b", status: "completed " }), ride({ id: "c", status: "COMPLETED_BY_DRIVER" }), ride({ id: "d", status: "" })],
      week()
    );
    expect(e.counted).toHaveLength(0);
    // « FAILED » (casse différente) n'est pas dans la liste blanche : à vérifier, hors total.
    expect(earningsFor([ride({ paymentStatus: "FAILED" })], week()).counted[0]!.state).toBe("paymentUnknown");
  });

  it("identifiants en double : chaque entrée reçue est comptée (Firestore garantit l'unicité des ids ; l'écran ne déduplique pas)", () => {
    const r = ride({ id: "dup", driverShareCents: 500 });
    const e = earningsFor([r, { ...r }], week());
    expect(e.totalCents).toBe(1000);
    expect(e.counted).toHaveLength(2);
  });
});

describe("montants extrêmes", () => {
  const wk = periodBounds("week", 0, new Date("2026-12-10T12:00:00Z"));
  const big = (id: string, cents: number) => ride({ id, driverShareCents: cents, reservationDate: new Date("2026-12-09T10:00:00Z") });

  it("grands montants exacts tant que le total reste un entier sûr (≤ 2^53 - 1)", () => {
    const e = earningsFor([big("a", 1_000_000_000), big("b", 1_000_000_000)], wk);
    expect(e.totalCents).toBe(2_000_000_000);
    expect(Number.isSafeInteger(e.totalCents)).toBe(true);
    const pennies = earningsFor(Array.from({ length: 5000 }, (_, i) => big(`p${i}`, 1)), wk);
    expect(pennies.totalCents).toBe(5000);
  });

  it("part supérieure à l'entier sûr : jamais comptée", () => {
    const e = earningsFor([big("a", Number.MAX_SAFE_INTEGER + 1), big("b", 1e300), big("c", 1_000_000_001), big("d", Number.MAX_SAFE_INTEGER)], wk);
    expect(e.totalCents).toBe(0);
    expect(e.counted.every((l) => l.state === "unknownAmount")).toBe(true);
  });

  it("spokenEuros : grands montants et centimes sans erreur d'arrondi", () => {
    expect(spokenEuros(1_000_000_000)).toBe("10000000 euros");
    expect(spokenEuros(1_000_000_001)).toBe("montant indisponible");
    expect(spokenEuros(Number.MAX_SAFE_INTEGER)).toBe("montant indisponible");
    expect(spokenEuros(99)).toBe("0 euro et 99 centimes");
    expect(spokenEuros(Number.MAX_SAFE_INTEGER + 1)).toBe("montant indisponible");
    expect(spokenEuros(-100)).toBe("montant indisponible");
    expect(spokenEuros(12.5)).toBe("montant indisponible");
  });
});

describe("maskIban : Unicode et longueurs", () => {
  const FR = "FR7630006000011234567890189";
  const make = (n: number) => "DE" + "9".repeat(n - 2);

  it("longueurs 14/15 et 33/34/35", () => {
    expect(maskIban(make(14))).toBeNull();
    expect(maskIban(make(15))).toBe("•••• 9999");
    expect(maskIban(make(19))).toBe("•••• 9999");
    expect(maskIban(make(20))).toBe("DE99 •••• 9999");
    expect(maskIban(make(33))).toBe("DE99 •••• 9999");
    expect(maskIban(make(34))).toBe("DE99 •••• 9999");
    expect(maskIban(make(35))).toBeNull();
  });

  it("34 caractères groupés par espaces, 35 avec espaces : mêmes verdicts", () => {
    const group = (s: string) => s.replace(/(.{4})/g, "$1 ").trim();
    expect(maskIban(group(make(34)))).toBe("DE99 •••• 9999");
    expect(maskIban(group(make(35)))).toBeNull();
  });

  it("espaces insécables et autres blancs Unicode reconnus par \\s sont retirés", () => {
    expect(maskIban(`FR76\u00A03000\u20096000\uFEFF\u30000112\t3456\n7890\r189`)).toBe("FR76 •••• 0189");
  });

  it("espaces de largeur nulle, BOM, retours de contrôle : refusés (rien d'affiché)", () => {
    for (const sep of ["\u200B", "\u200C", "\u200D", "\u2060", "\u0000", "\u00AD"]) {
      expect(maskIban(FR.slice(0, 4) + sep + FR.slice(4))).toBeNull();
    }
  });

  it("chiffres/lettres pleine chasse, homoglyphes cyrilliques, emoji, combinants : refusés", () => {
    expect(maskIban("ＦＲ７６３０００６０００００１１２３４５６７８９０１８９")).toBeNull();
    expect(maskIban("FR7630006000011234567890189".replace("F", "\u0424"))).toBeNull();
    expect(maskIban("\u0410" + FR.slice(1))).toBeNull(); // А cyrillique
    expect(maskIban(FR + "\u{1F600}")).toBeNull();
    expect(maskIban("E\u0301" + FR.slice(1))).toBeNull(); // É décomposé
    expect(maskIban("\u212A" + FR.slice(1))).toBeNull(); // signe Kelvin
  });

  it("sortie : jamais plus de 8 caractères alphanumériques, quelle que soit l'entrée acceptée", () => {
    for (const v of [FR, make(34), make(15), ` ${FR.toLowerCase()} `, "\u00A0" + FR]) {
      const out = maskIban(v);
      expect(out).not.toBeNull();
      expect(out!.replace(/[^A-Za-z0-9]/g, "").length).toBeLessThanOrEqual(8);
      expect(out).toMatch(/^([A-Z0-9]{4} )?•••• [A-Z0-9]{4}$/);
    }
  });

  it("minuscules spéciales dont la mise en majuscules change la longueur ou la lettre (ß, ſ, ı) : constat de comportement", () => {
    // `toUpperCase` : « ß » -> « SS », « ſ » -> « S », « ı » -> « I ». Ces caractères ne sont pas
    // [A-Za-z0-9] mais passent le filtre APRÈS conversion. Sans fuite (≤ 8 caractères affichés), mais
    // la valeur affichée n'est pas celle stockée. Test épinglé pour signaler tout changement.
    const withSharpS = FR.slice(0, 4) + "ß" + FR.slice(5);
    const out = maskIban(withSharpS);
    expect(out === null || out.replace(/[^A-Z0-9]/g, "").length <= 8).toBe(true);
  });
});
