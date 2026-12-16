// Lot M4e, aller-retour 1 : annulation faute de chauffeur (D-038), frais à reconfirmer, statut inconnu.
import { describe, expect, it } from "vitest";
import { ClientApiError } from "../src/api/errors";
import { classifyCancelError } from "../src/ride/cancelFlow";
import { createPoller, MAX_INVALID_READS, type Timers } from "../src/ride/poller";
import { cancelledMessage, parseRide } from "../src/ride/ride";

const raw = (cancellation: unknown) => ({
  ride: { id: "r1", status: "cancelled", depart: "A", arrivee: "B", cancellation },
  driver: null,
  tracking: null,
});

describe("aller-retour 1", () => {
  it("annulation faute de chauffeur : message sans somme débitée", () => {
    const v = parseRide(raw({ by: "no_driver", feeCents: 0, paymentOutcome: "released" }));
    expect(cancelledMessage(v)).toBe("Aucun chauffeur disponible. Aucune somme n'est débitée.");
  });
  it("fee_confirmation_required : le montant du serveur est proposé à la confirmation", () => {
    const f = classifyCancelError(new ClientApiError(409, "fee_confirmation_required", "x", { newFeeCents: 1000, message: "Frais" }));
    expect(f).toMatchObject({ kind: "fee_changed", quote: { feeCents: 1000 } });
  });
  it("statut inconnu : le sondage s'arrête après 3 lectures illisibles consécutives", async () => {
    const queue: Array<() => void> = [];
    const timers: Timers = { set: (fn) => (queue.push(fn), queue.length), clear: () => undefined };
    const errors: boolean[] = [];
    const p = createPoller<string>({ fetch: async () => { throw new ClientApiError(0, "invalid_response", "x"); }, onData: () => undefined, onError: (_e, fatal) => errors.push(fatal), isDone: () => false, timers });
    p.start();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    for (let n = 0; n < MAX_INVALID_READS; n++) {
      queue.shift()?.();
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    expect(errors.slice(0, MAX_INVALID_READS)).toEqual([false, false, true]);
    expect(p.isRunning()).toBe(false);
  });
});
