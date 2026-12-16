import { vi } from "vitest";

// Aides des tests hostiles de l'appli Client (lot M4a, QA).

// Requête avec corps brut (permet d'envoyer 1e999, du JSON invalide, etc.).
export function rawRequest(path: string, opts: { method?: string; token?: string; raw?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return new Request(`http://localhost${path}`, { method: opts.method ?? "POST", headers, body: opts.raw });
}

// Horloge : seul `Date` est figé (les minuteries et le réseau restent réels).
export function freezeClock(atMs: number = Date.now()): { set: (ms: number) => void; now: () => number } {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(atMs);
  return { set: (ms) => vi.setSystemTime(ms), now: () => Date.now() };
}
export const unfreezeClock = () => vi.useRealTimers();

// Stripe simulé qui respecte les clés d'idempotence (comme le vrai Stripe : même clé = même objet).
export function installStripeFake(stripeMock: any) {
  const store: Record<string, any> = {};
  const idem = new Map<string, any>();
  let seq = 0;
  const once = <T>(key: string | undefined, make: () => T): T => {
    if (key && idem.has(key)) return idem.get(key);
    const v = make();
    if (key) idem.set(key, v);
    return v;
  };
  stripeMock.customers.create.mockImplementation(async (_p: any, o: any) => once(o?.idempotencyKey, () => ({ id: `cus_h${++seq}` })));
  stripeMock.paymentIntents.create.mockImplementation(async (p: any, o: any) =>
    once(o?.idempotencyKey, () => {
      const id = `pi_h${++seq}`;
      store[id] = { id, amount: p.amount, metadata: p.metadata, customer: p.customer, status: "requires_payment_method", client_secret: `${id}_secret_x` };
      return store[id];
    })
  );
  stripeMock.paymentIntents.retrieve.mockImplementation(async (id: string) => store[id]);
  stripeMock.paymentIntents.cancel.mockImplementation(async (id: string) => {
    if (store[id]) store[id].status = "canceled";
    return store[id] ?? { status: "canceled" };
  });
  stripeMock.setupIntents.create.mockImplementation(async (p: any, o: any) =>
    once(o?.idempotencyKey, () => {
      const id = `seti_h${++seq}`;
      store[id] = { id, metadata: p.metadata, status: "requires_payment_method", client_secret: `${id}_secret_x` };
      return store[id];
    })
  );
  stripeMock.setupIntents.retrieve.mockImplementation(async (id: string) => store[id]);
  stripeMock.ephemeralKeys.create.mockResolvedValue({ secret: "ek_test_1" });
  return { store, authorize: (id: string) => (store[id].status = "requires_capture") };
}
