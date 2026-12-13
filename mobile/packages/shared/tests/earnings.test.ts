import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DISPLAY_COMMISSION_PERCENT,
  EARNINGS_DISCLAIMER,
  EARNING_STATUSES,
  EXCLUDED_PAYMENT,
  earningsFor,
  hydratePayoutAccount,
  maskIban,
  periodBounds,
  rideEarningDate,
  spokenEuros,
} from "../src/earnings";
import { hydrateHistoryRide, type HistoryRide } from "../src/rides";

// Dates construites en heure locale : les tests valent quel que soit le fuseau de la machine.
const local = (y: number, m: number, d: number, h = 0, min = 0, s = 0) => new Date(y, m - 1, d, h, min, s);

function ride(over: Partial<HistoryRide> & { id?: string }): HistoryRide {
  return {
    id: over.id ?? "r",
    reservationId: "R1",
    status: "completed",
    departZone: "Paris 8e",
    arriveeZone: "CDG",
    prix: 100,
    driverShareCents: 8000,
    paymentStatus: "captured",
    reservationDate: local(2026, 12, 9, 10),
    createdAt: local(2026, 12, 1, 10),
    ...over,
  };
}

// Semaine du lundi 7 au dimanche 13 décembre 2026 (le 13 est un dimanche).
const NOW = local(2026, 12, 10, 12);
const WEEK = periodBounds("week", 0, NOW);

describe("periodBounds : semaine", () => {
  it("lundi 00:00 inclus, lundi suivant 00:00 exclu, libellé", () => {
    expect(WEEK.start).toEqual(local(2026, 12, 7));
    expect(WEEK.end).toEqual(local(2026, 12, 14));
    expect(WEEK.label).toBe("Semaine du 7 au 13 déc. 2026");
  });
  it("le dimanche et le lundi eux-mêmes tombent dans la bonne semaine", () => {
    expect(periodBounds("week", 0, local(2026, 12, 13, 23, 59, 59)).start).toEqual(local(2026, 12, 7));
    expect(periodBounds("week", 0, local(2026, 12, 14, 0, 0, 0)).start).toEqual(local(2026, 12, 14));
    expect(periodBounds("week", 0, local(2026, 12, 7, 0, 0, 0)).start).toEqual(local(2026, 12, 7));
  });
  it("semaines précédentes", () => {
    expect(periodBounds("week", -1, NOW).start).toEqual(local(2026, 11, 30));
    expect(periodBounds("week", -1, NOW).label).toBe("Semaine du 30 nov. au 6 déc. 2026");
    expect(periodBounds("week", -2, NOW).start).toEqual(local(2026, 11, 23));
  });
  it("semaine à cheval sur deux années", () => {
    const b = periodBounds("week", 0, local(2027, 1, 1, 9));
    expect(b.start).toEqual(local(2026, 12, 28));
    expect(b.end).toEqual(local(2027, 1, 4));
    expect(b.label).toBe("Semaine du 28 déc. 2026 au 3 janv. 2027");
  });
  it("changements d'heure (29/03/2026, 25/10/2026) : bornes à minuit local, 7 jours calendaires", () => {
    for (const d of [local(2026, 3, 29, 12), local(2026, 10, 25, 12), local(2026, 3, 30, 1), local(2026, 10, 26, 0, 30)]) {
      const b = periodBounds("week", 0, d);
      expect(b.start.getDay()).toBe(1);
      expect([b.start.getHours(), b.start.getMinutes(), b.end.getHours(), b.end.getMinutes()]).toEqual([0, 0, 0, 0]);
      expect(b.end).toEqual(new Date(b.start.getFullYear(), b.start.getMonth(), b.start.getDate() + 7));
      expect(d.getTime() >= b.start.getTime() && d.getTime() < b.end.getTime()).toBe(true);
    }
    // Course du dimanche 29/03/2026 à 23:30 : dans la semaine du 23 au 29 mars.
    const b = periodBounds("week", 0, local(2026, 3, 29, 23, 30));
    expect(b.start).toEqual(local(2026, 3, 23));
    expect(b.end).toEqual(local(2026, 3, 30));
  });
  it("offset positif, décimal, NaN ou infini refusé", () => {
    for (const bad of [1, 0.5, -0.5, NaN, Infinity, -Infinity, 1e9]) {
      expect(() => periodBounds("week", bad, NOW)).toThrow(RangeError);
      expect(() => periodBounds("month", bad, NOW)).toThrow(RangeError);
    }
    expect(() => periodBounds("year" as never, 0, NOW)).toThrow(RangeError);
    expect(() => periodBounds("week", 0, new Date(NaN))).toThrow(RangeError);
  });
});

describe("periodBounds : mois", () => {
  it("mois civil et libellé", () => {
    const b = periodBounds("month", 0, NOW);
    expect(b.start).toEqual(local(2026, 12, 1));
    expect(b.end).toEqual(local(2027, 1, 1));
    expect(b.label).toBe("Décembre 2026");
  });
  it("fins de mois, passage d'année, février bissextile 2028", () => {
    expect(periodBounds("month", 0, local(2026, 12, 31, 23, 59, 59)).start).toEqual(local(2026, 12, 1));
    expect(periodBounds("month", -12, NOW).label).toBe("Décembre 2025");
    expect(periodBounds("month", -1, local(2027, 1, 15)).label).toBe("Décembre 2026");
    const feb = periodBounds("month", 0, local(2028, 2, 29, 12));
    expect(feb.start).toEqual(local(2028, 2, 1));
    expect(feb.end).toEqual(local(2028, 3, 1));
    expect(feb.label).toBe("Février 2028");
    // 31 mars -> mois précédent = février (pas de débordement sur « 31 février »).
    expect(periodBounds("month", -1, local(2026, 3, 31)).start).toEqual(local(2026, 2, 1));
    expect(periodBounds("month", -1, local(2026, 3, 31)).end).toEqual(local(2026, 3, 1));
  });
});

describe("rideEarningDate", () => {
  it("date de la course, sinon création, sinon aucune", () => {
    expect(rideEarningDate(ride({}))).toEqual(local(2026, 12, 9, 10));
    expect(rideEarningDate(ride({ reservationDate: null }))).toEqual(local(2026, 12, 1, 10));
    expect(rideEarningDate(ride({ reservationDate: null, createdAt: null }))).toBeNull();
  });
});

describe("earningsFor", () => {
  it("statuts comptés, exclus et hors période (scénario du critère 3)", () => {
    const rides = [
      ride({ id: "a", status: "completed", driverShareCents: 8000 }),
      ride({ id: "b", status: "completed_by_driver", driverShareCents: 4000, paymentStatus: "authorized" }),
      ride({ id: "c", status: "cancelled", driverShareCents: 5000 }),
      ride({ id: "d", status: "completed_by_driver", driverShareCents: 6000, paymentStatus: "failed" }),
      ride({ id: "e", status: "in_progress", driverShareCents: 7000 }),
      ride({ id: "f", status: "assigned", driverShareCents: 7000 }),
      ride({ id: "g", status: "completed", driverShareCents: 9000, reservationDate: local(2026, 12, 6, 23, 59) }),
    ];
    const e = earningsFor(rides, WEEK);
    expect(e.totalCents).toBe(12000);
    expect(e.collectedCents).toBe(8000);
    expect(e.pendingCents).toBe(4000);
    expect(e.countedRides).toBe(2);
    expect(e.counted.map((l) => [l.ride.id, l.state]).sort()).toEqual([
      ["a", "collected"],
      ["b", "pending"],
      ["d", "notCounted"],
    ]);
    expect(EARNING_STATUSES).toEqual(["completed_by_driver", "completed"]);
    expect(EXCLUDED_PAYMENT).toEqual(["failed", "released"]);
  });
  it("paiement released exclu, action_required en attente", () => {
    const e = earningsFor(
      [
        ride({ id: "a", paymentStatus: "released" }),
        ride({ id: "b", status: "completed_by_driver", paymentStatus: "action_required", driverShareCents: 1000 }),
        ride({ id: "c", paymentStatus: null, driverShareCents: 500 }),
        ride({ id: "d", paymentStatus: "paid_wallet", driverShareCents: 700 }),
      ],
      WEEK
    );
    expect(e.counted.find((l) => l.ride.id === "a")?.state).toBe("notCounted");
    expect(e.counted.find((l) => l.ride.id === "b")?.state).toBe("pending");
    expect(e.counted.find((l) => l.ride.id === "c")?.state).toBe("paymentUnknown");
    expect(e.counted.find((l) => l.ride.id === "d")?.state).toBe("collected");
    expect(e.totalCents).toBe(1700);
  });
  it("bornes : lundi 00:00 inclus, lundi suivant 00:00 exclu, dimanche 23:59 inclus", () => {
    const at = (d: Date, id: string) => ride({ id, reservationDate: d, driverShareCents: 100 });
    const e = earningsFor(
      [at(local(2026, 12, 7, 0, 0, 0), "in1"), at(local(2026, 12, 13, 23, 59, 59), "in2"), at(local(2026, 12, 14, 0, 0, 0), "out1"), at(new Date(local(2026, 12, 7).getTime() - 1), "out2")],
      WEEK
    );
    expect(e.counted.map((l) => l.ride.id).sort()).toEqual(["in1", "in2"]);
    expect(e.totalCents).toBe(200);
  });
  it("repli sur createdAt ; sans aucune date, hors période", () => {
    const e = earningsFor(
      [
        ride({ id: "a", reservationDate: null, createdAt: local(2026, 12, 8), driverShareCents: 300 }),
        ride({ id: "b", reservationDate: null, createdAt: null, driverShareCents: 999 }),
      ],
      WEEK
    );
    expect(e.counted.map((l) => l.ride.id)).toEqual(["a"]);
    expect(e.totalCents).toBe(300);
  });
  it("parts hostiles : jamais comptées, jamais recalculées depuis le prix", () => {
    const bad = [null, -1, NaN, Infinity, 12.5, "8000", {}, [], undefined, Number.MAX_SAFE_INTEGER + 2];
    const rides = bad.map((v, i) => hydrateHistoryRide(`h${i}`, { status: "completed", paymentStatus: "captured", prix: 100, driverShareCents: v, reservationDate: local(2026, 12, 9) }));
    const e = earningsFor(rides, WEEK);
    expect(e.totalCents).toBe(0);
    expect(e.countedRides).toBe(0);
    expect(e.counted).toHaveLength(bad.length);
    expect(e.counted.every((l) => l.state === "unknownAmount")).toBe(true);
    // Même si le prix est présent, aucune part n'est déduite.
    expect(earningsFor([ride({ prix: 100, driverShareCents: null })], WEEK).totalCents).toBe(0);
  });
  it("part nulle (0) acceptée et comptée", () => {
    const e = earningsFor([ride({ driverShareCents: 0 })], WEEK);
    expect(e.countedRides).toBe(1);
    expect(e.totalCents).toBe(0);
  });
  it("somme exacte en centimes entiers sur 1 000 courses", () => {
    const rides = Array.from({ length: 1000 }, (_, i) =>
      ride({ id: `r${i}`, status: i % 2 ? "completed" : "completed_by_driver", driverShareCents: 1 + (i % 7) * 33, reservationDate: local(2026, 12, 7 + (i % 7), 8, i % 60) })
    );
    let expected = 0;
    let collected = 0;
    for (const r of rides) {
      expected += r.driverShareCents ?? 0;
      if (r.status === "completed") collected += r.driverShareCents ?? 0;
    }
    const e = earningsFor(rides, WEEK);
    expect(e.totalCents).toBe(expected);
    expect(e.collectedCents).toBe(collected);
    expect(e.collectedCents + e.pendingCents).toBe(e.totalCents);
    expect(e.countedRides).toBe(1000);
    expect(Number.isInteger(e.totalCents)).toBe(true);
  });
  it("liste triée, plus récentes d'abord ; entrée non modifiée", () => {
    const rides = [ride({ id: "a", reservationDate: local(2026, 12, 8) }), ride({ id: "b", reservationDate: local(2026, 12, 11) })];
    const copy = [...rides];
    expect(earningsFor(rides, WEEK).counted.map((l) => l.ride.id)).toEqual(["b", "a"]);
    expect(rides).toEqual(copy);
  });
  it("liste vide", () => {
    expect(earningsFor([], WEEK)).toEqual({ totalCents: 0, collectedCents: 0, pendingCents: 0, countedRides: 0, counted: [] });
  });
});

describe("earningsFor : liste blanche des paiements", () => {
  const st = (status: string, paymentStatus: string | null) => earningsFor([ride({ status, paymentStatus })], WEEK).counted[0]!.state;
  it("completed : encaissée seulement si captured / paid_wallet", () => {
    for (const p of ["captured", "paid_wallet"]) expect(st("completed", p)).toBe("collected");
    for (const p of ["authorized", "card_saved", "hold_in_progress", "action_required", "paid", "refunded", "", "Captured", "CAPTURED", " captured", null]) expect(st("completed", p)).toBe("paymentUnknown");
  });
  it("completed_by_driver : en attente pour les six statuts connus, sinon à vérifier", () => {
    for (const p of ["authorized", "card_saved", "hold_in_progress", "action_required", "captured", "paid_wallet"]) expect(st("completed_by_driver", p)).toBe("pending");
    for (const p of ["paid", "Authorized", "", null]) expect(st("completed_by_driver", p)).toBe("paymentUnknown");
  });
  it("failed / released restent « non comptée » ; paymentUnknown hors total et hors countedRides", () => {
    expect(st("completed", "failed")).toBe("notCounted");
    expect(st("completed_by_driver", "released")).toBe("notCounted");
    const e = earningsFor([ride({ paymentStatus: "mystère", driverShareCents: 5000 })], WEEK);
    expect([e.totalCents, e.countedRides]).toEqual([0, 0]);
  });
  it("part > 1e9 centimes : montant indisponible", () => {
    expect(earningsFor([ride({ driverShareCents: 1e9 })], WEEK).totalCents).toBe(1e9);
    const bad = earningsFor([ride({ driverShareCents: 1e9 + 1 })], WEEK);
    expect([bad.totalCents, bad.counted[0]!.state]).toEqual([0, "unknownAmount"]);
  });
});

describe("hydrateHistoryRide (M3e)", () => {
  it("paymentStatus absent ou illisible -> null ; sinon recopié", () => {
    expect(hydrateHistoryRide("a", {}).paymentStatus).toBeNull();
    expect(hydrateHistoryRide("a", { paymentStatus: 3 }).paymentStatus).toBeNull();
    expect(hydrateHistoryRide("a", { paymentStatus: "" }).paymentStatus).toBeNull();
    expect(hydrateHistoryRide("a", { paymentStatus: "failed" }).paymentStatus).toBe("failed");
  });
  it("part retenue seulement si entier ≥ 0", () => {
    expect(hydrateHistoryRide("a", { driverShareCents: 8000 }).driverShareCents).toBe(8000);
    expect(hydrateHistoryRide("a", { driverShareCents: 0 }).driverShareCents).toBe(0);
    for (const v of [-1, 12.5, NaN, Infinity, "8000", null, {}]) {
      expect(hydrateHistoryRide("a", { driverShareCents: v }).driverShareCents).toBeNull();
    }
  });
});

describe("maskIban", () => {
  it("masque : 4 premiers + 4 derniers", () => {
    expect(maskIban("FR7630006000011234567890189")).toBe("FR76 •••• 0189");
    expect(maskIban(" fr76 3000 6000 0112 3456 7890 189 ")).toBe("FR76 •••• 0189");
    expect(maskIban("FR7630006000011234567890189\n")).toBe("FR76 •••• 0189");
  });
  it("jamais plus de 8 caractères réels, jamais le milieu", () => {
    const iban = "FR7630006000011234567890189";
    const out = maskIban(iban) as string;
    expect(out.replace(/[^A-Z0-9]/g, "")).toHaveLength(8);
    expect(maskIban("FR7630006000011234")).toBe("•••• 1234"); // 18 caractères : 4 derniers seulement
    expect(maskIban("fr76ß0006000011234567")).toBeNull(); // « ß » non ASCII refusé avant mise en majuscules
    expect(out).not.toContain("3000600001123456789");
    for (const len of [15, 20, 27, 34]) {
      const v = "DE" + "1".repeat(len - 2);
      expect((maskIban(v) as string).replace(/[^A-Z0-9]/g, "").length).toBeLessThanOrEqual(8);
    }
  });
  it("valeurs illisibles -> null", () => {
    for (const v of ["", "   ", null, undefined, 123456789012345, {}, [], true, "FR763000600001", "FR76-3000-6000-0112-3456", "FR76 3000 €", "<script>alert(1)</script>", "é".repeat(20), "A".repeat(35), "A".repeat(10_000)]) {
      expect(maskIban(v)).toBeNull();
    }
    expect(maskIban("FR7630006000011")).not.toBeNull(); // 15 caractères : minimum
  });
  it("hydratePayoutAccount : seul ibanMasked sort, l'IBAN complet jamais", () => {
    const full = "FR7630006000011234567890189";
    const acc = hydratePayoutAccount({ bank: { iban: full, holder: "Jean Dupont" }, name: "Jean" });
    expect(acc).toEqual({ ibanMasked: "FR76 •••• 0189" });
    expect(JSON.stringify(acc)).not.toContain(full);
    expect(JSON.stringify(acc)).not.toContain("Dupont");
    for (const bad of [undefined, null, 3, "x", {}, { bank: null }, { bank: 3 }, { bank: { iban: 12 } }, { bank: { iban: "court" } }]) {
      expect(hydratePayoutAccount(bad)).toEqual({ ibanMasked: null });
    }
  });
});

describe("affichage", () => {
  it("montants lus en toutes lettres", () => {
    expect(spokenEuros(41280)).toBe("412 euros et 80 centimes");
    expect(spokenEuros(100)).toBe("1 euro");
    expect(spokenEuros(101)).toBe("1 euro et 1 centime");
    expect(spokenEuros(0)).toBe("0 euro");
    expect(spokenEuros(null)).toBe("montant indisponible");
    expect(spokenEuros(NaN)).toBe("montant indisponible");
  });
  it("taux affiché = COMMISSION_RATE du serveur (miroir de lib/rides/pool.ts)", () => {
    const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../lib/rides/pool.ts"), "utf8");
    const match = /export const COMMISSION_RATE = ([0-9.]+);/.exec(source);
    expect(match).not.toBeNull();
    expect(Math.round(Number(match?.[1]) * 100)).toBe(DISPLAY_COMMISSION_PERCENT);
    expect(EARNINGS_DISCLAIMER).toContain(`${DISPLAY_COMMISSION_PERCENT} %`);
    expect(EARNINGS_DISCLAIMER).toContain("fait foi");
    expect(EARNINGS_DISCLAIMER).toContain("estimés");
  });
});
