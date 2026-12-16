// QA hostile du lot M4d (paiement) : machine d'états, reprise, garde des clés Stripe, montants.
// Tests uniquement (aucun code applicatif modifié). `it("CORRIGÉ ...")` = défaut constaté, le test réussira quand il sera corrigé.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import appConfig from "../app.config";
import { stripeKeyProblems } from "../config-guard";
import { createClientApi, type FetchImpl } from "../src/api/client";
import { endpoints } from "../src/api/endpoints";
import { ClientApiError, GENERIC_ERROR } from "../src/api/errors";
import { parseOrderFinalized } from "../src/api/types";
import { PENDING_ORDER_KEY } from "../src/constants";
import {
  CARD_FAILED_MESSAGE,
  SHEET_UNAVAILABLE_MESSAGE,
  buildSheetParams,
  classifyOrderError,
  createSingleFlight,
  isOrderId,
  runCheckout,
  type CheckoutDeps,
  type CheckoutInput,
  type SheetOutcome,
} from "../src/payment/checkout";
import { finalizePending, type FinalizeDeps } from "../src/payment/finalize";
import { createPendingOrderStore, type KeyValueStore } from "../src/payment/pendingOrder";
import type { OrderStarted } from "../src/api/types";

const ROOT = join(__dirname, "..");
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), "utf8");

const INPUT: CheckoutInput = { quoteId: "q-1", expectedTotalCents: 7600, luggage: 1, note: "Interphone" };
const CTX = { returnURL: "izymoto-client-staging://stripe-redirect", testEnv: true };
const ORDER: OrderStarted = {
  orderId: "ord-12345678",
  intentType: "payment",
  totalCents: 7600,
  holdScheduledFor: null,
  payment: { clientSecret: "pi_1_secret_ZZSECRET", customerId: "cus_1", ephemeralKeySecret: "ek_test_ZZEPHEM" },
};
const err = (status: number, code: string, extra: Record<string, unknown> = {}) => new ClientApiError(status, code, "", extra);

function memory(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  const store: KeyValueStore = {
    getItem: async (k) => data.get(k) ?? null,
    setItem: async (k, v) => void data.set(k, v),
    removeItem: async (k) => void data.delete(k),
  };
  return { data, store };
}

function harness(over: Partial<CheckoutDeps> = {}, outcome: SheetOutcome = { status: "success" }) {
  const calls = { order: 0, init: 0, present: 0, save: [] as string[], clear: 0, orderInputs: [] as CheckoutInput[] };
  const deps: CheckoutDeps = {
    order: async (i) => {
      calls.order++;
      calls.orderInputs.push(i);
      return ORDER;
    },
    initSheet: async () => {
      calls.init++;
      return { ok: true };
    },
    presentSheet: async () => {
      calls.present++;
      return outcome;
    },
    savePending: async (id) => void calls.save.push(id),
    clearPending: async () => void calls.clear++,
    ...over,
  };
  return { deps, calls };
}

// ---------------------------------------------------------------------------------------------
describe("QA M4d : machine d'états du paiement", () => {
  it("double appui (et rafale de 6) : une seule commande, une seule feuille, les autres appuis ignorés", async () => {
    const flight = createSingleFlight();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness({
      presentSheet: async () => {
        h.calls.present++;
        await gate;
        return { status: "success" };
      },
    });
    const press = () => flight.run(() => runCheckout(h.deps, INPUT, CTX));
    const all = [press(), press(), press(), press(), press(), press()];
    release();
    const results = await Promise.all(all);
    expect(results.filter((r) => r === null)).toHaveLength(5);
    expect(results.filter((r) => r !== null)).toEqual([{ kind: "paid", orderId: "ord-12345678" }]);
    expect(h.calls).toMatchObject({ order: 1, init: 1, present: 1 });
  });

  it("appui pendant l'ouverture de la feuille puis après annulation : le second parcours repart proprement", async () => {
    const flight = createSingleFlight();
    const h = harness({}, { status: "canceled" });
    expect(await flight.run(() => runCheckout(h.deps, INPUT, CTX))).toEqual({ kind: "canceled" });
    expect(flight.busy).toBe(false);
    expect(await flight.run(() => runCheckout(h.deps, INPUT, CTX))).toEqual({ kind: "canceled" });
    expect(h.calls.order).toBe(2);
    expect(h.calls.clear).toBe(2);
  });

  it("appuis pendant finalize : trois finalisations concurrentes donnent le même résultat, puis plus rien à finaliser", async () => {
    const { data, store } = memory({ [PENDING_ORDER_KEY + "A"]: "ord-12345678" });
    const pending = createPendingOrderStore(store, "A");
    let calls = 0;
    const deps: FinalizeDeps = {
      readPending: () => pending.read(),
      clearPending: () => pending.clear(),
      finalize: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 5));
        return { bookingId: "card_pi_1", reservationId: "CMD-ABC123", status: "searching", paymentStatus: "authorized" };
      },
    };
    const rs = await Promise.all([finalizePending(deps, "afterPayment"), finalizePending(deps, "afterPayment"), finalizePending(deps, "resume")]);
    for (const r of rs) expect(r).toEqual({ kind: "done", reservationId: "CMD-ABC123", bookingId: "card_pi_1" });
    expect(data.size).toBe(0);
    const callsBefore = calls;
    expect(await finalizePending(deps, "afterPayment")).toEqual({ kind: "none" });
    expect(calls).toBe(callsBefore);
  });

  it("écran de confirmation : verrou `running` posé avant tout await et levé dans finally ; « Réessayer » relance la même fonction", () => {
    const src = read("app", "paiement.tsx");
    expect(src).toMatch(/if \(running\.current\) return;\s*running\.current = true;/);
    expect(src).toMatch(/finally \{\s*running\.current = false;/);
    expect(src).toMatch(/onPress=\{\(\) => void run\(\)\}/);
  });

  it("exception au milieu : commande qui lève n'importe quoi (chaîne, null, undefined, Error contenant un secret) -> message générique, aucune feuille, aucun secret", async () => {
    for (const thrown of ["boom", null, undefined, 42, new Error("clientSecret pi_1_secret_ZZSECRET"), { secret: "ek_test_ZZEPHEM" }]) {
      const h = harness({ order: async () => Promise.reject(thrown) });
      const r = await runCheckout(h.deps, INPUT, CTX);
      expect(r).toEqual({ kind: "error", message: GENERIC_ERROR });
      expect(h.calls.init + h.calls.present + h.calls.save.length).toBe(0);
    }
    const sync = harness({ order: () => { throw new Error("sync pi_1_secret_ZZSECRET"); } });
    expect(await runCheckout(sync.deps, INPUT, CTX)).toEqual({ kind: "error", message: GENERIC_ERROR });
  });

  it("exception au milieu : stockage en panne (save/clear rejettent) ne casse jamais le parcours ; initSheet qui lève -> feuille indisponible", async () => {
    const h1 = harness({ savePending: async () => Promise.reject(new Error("disk full")), clearPending: async () => Promise.reject(new Error("disk full")) });
    expect(await runCheckout(h1.deps, INPUT, CTX)).toEqual({ kind: "paid", orderId: "ord-12345678" });
    const h2 = harness({ initSheet: async () => Promise.reject(new Error("native")), clearPending: async () => Promise.reject(new Error("x")) });
    expect(await runCheckout(h2.deps, INPUT, CTX)).toEqual({ kind: "error", message: SHEET_UNAVAILABLE_MESSAGE });
    expect(h2.calls.present).toBe(0);
    const h3 = harness({ presentSheet: () => { throw new Error("native sync"); } });
    expect((await runCheckout(h3.deps, INPUT, CTX)).kind).toBe("card_failed");
  });

  it("annulation de la feuille : identifiant effacé même si l'effacement échoue ; aucun message d'erreur", async () => {
    const h = harness({ clearPending: async () => Promise.reject(new Error("x")) }, { status: "canceled" });
    expect(await runCheckout(h.deps, INPUT, CTX)).toEqual({ kind: "canceled" });
  });

  it("carte refusée puis seconde tentative : message court, aucun secret, l'identifiant du second essai remplace le premier", async () => {
    const pending: string[] = [];
    const mk = (orderId: string, outcome: SheetOutcome) =>
      harness({ order: async () => ({ ...ORDER, orderId }), savePending: async (id) => void (pending[0] = id), clearPending: async () => void (pending.length = 0) }, outcome);
    const first = await runCheckout(mk("ord-aaaaaaaa", { status: "failed" }).deps, INPUT, CTX);
    expect(first).toEqual({ kind: "card_failed", message: CARD_FAILED_MESSAGE });
    expect(JSON.stringify(first)).not.toMatch(/secret|ek_|cus_|pi_/);
    expect(pending).toEqual(["ord-aaaaaaaa"]);
    expect(await runCheckout(mk("ord-bbbbbbbb", { status: "success" }).deps, INPUT, CTX)).toEqual({ kind: "paid", orderId: "ord-bbbbbbbb" });
    expect(pending).toEqual(["ord-bbbbbbbb"]);
  });

  it("price_changed répété 10 fois : jamais de feuille ni d'identifiant mémorisé, aucune boucle cachée, le prix envoyé reste celui affiché", async () => {
    const h = harness({
      order: async (i) => {
        h.calls.order++;
        h.calls.orderInputs.push(i);
        return Promise.reject(err(409, "price_changed", { newTotalCents: 9900, previousTotalCents: 7600 }));
      },
    });
    for (let i = 0; i < 10; i++) expect(await runCheckout(h.deps, INPUT, CTX)).toEqual({ kind: "price_changed", newTotalCents: 9900 });
    expect(h.calls.order).toBe(10);
    expect(h.calls.init + h.calls.present + h.calls.save.length + h.calls.clear).toBe(0);
    for (const i of h.calls.orderInputs) expect(i.expectedTotalCents).toBe(7600);
  });

  it("price_changed : montants absurdes du serveur (NaN, Infinity, flottant, énorme, texte, objet) ignorés pour l'affichage", () => {
    for (const bad of [NaN, Infinity, -Infinity, 12.5, "9900", {}, [], null, undefined, -1]) {
      expect(classifyOrderError(err(409, "price_changed", { newTotalCents: bad }))).toEqual({ kind: "price_changed", newTotalCents: null });
    }
    expect(classifyOrderError(err(409, "price_changed", { newTotalCents: 0 }))).toEqual({ kind: "price_changed", newTotalCents: 0 });
  });

  it("quote_expired / quote_used / quote_not_found répétés : jamais d'effet de bord, résultat stable", async () => {
    for (const code of ["quote_expired", "quote_used", "quote_not_found"]) {
      const h = harness({ order: async () => Promise.reject(err(409, code)) });
      for (let i = 0; i < 5; i++) expect(await runCheckout(h.deps, INPUT, CTX)).toEqual({ kind: "quote_stale" });
      expect(h.calls.save.length + h.calls.init + h.calls.present + h.calls.clear).toBe(0);
    }
  });

  it("already_authorized avec orderId absent ou forgé : jamais mémorisé, jamais finalisé", async () => {
    const forged: unknown[] = [undefined, null, 123, true, "", " ", "../x", "a b", "x".repeat(101), "abc\n", "ord;DROP", {}, ["ord-1"], "é", "ord/../../admin", "ord?x=1", "ord\u0000"];
    for (const orderId of forged) {
      const h = harness({ order: async () => Promise.reject(err(409, "already_authorized", { orderId })) });
      const r = await runCheckout(h.deps, INPUT, CTX);
      expect(r.kind, JSON.stringify(orderId)).toBe("error");
      expect(h.calls.save).toEqual([]);
    }
    const noExtra = harness({ order: async () => Promise.reject(err(409, "already_authorized")) });
    expect((await runCheckout(noExtra.deps, INPUT, CTX)).kind).toBe("error");
    expect(noExtra.calls.save).toEqual([]);
  });

  it("already_authorized avec orderId bien formé mais étranger (serveur compromis) : finalisation refusée par le serveur (404), identifiant effacé, rien affiché", async () => {
    const mem = memory();
    const pending = createPendingOrderStore(mem.store, "A");
    const h = harness({ order: async () => Promise.reject(err(409, "already_authorized", { orderId: "00000000-0000-4000-8000-000000000000" })), savePending: (id) => pending.save(id) });
    const r = await runCheckout(h.deps, INPUT, CTX);
    expect(r).toEqual({ kind: "paid", orderId: "00000000-0000-4000-8000-000000000000" });
    expect(await pending.read()).toBe("00000000-0000-4000-8000-000000000000");
    const fin = await finalizePending(
      { readPending: () => pending.read(), clearPending: () => pending.clear(), finalize: async () => Promise.reject(err(404, "order_not_found")) },
      "afterPayment"
    );
    expect(fin).toEqual({ kind: "dropped", message: null });
    expect(mem.data.size).toBe(0);
  });

  it("phone_not_verified, invalid_address, payment_unavailable, 502, 429 : aucune feuille, aucun identifiant, messages français sans secret", async () => {
    const cases: [ClientApiError, string][] = [
      [err(409, "phone_not_verified"), "phone_not_verified"],
      [err(400, "invalid_address"), "invalid_address"],
      [err(503, "payment_unavailable"), "error"],
      [err(502, "payment_provider_failed"), "error"],
      [new ClientApiError(429, "rate_limited", "", {}, 30), "error"],
      [err(400, "phone_required"), "error"],
      [err(409, "quote_requires_devis"), "error"],
      [err(409, "order_in_progress"), "error"],
      [err(401, "unauthenticated"), "error"],
      [err(403, "not_client"), "error"],
    ];
    for (const [e, kind] of cases) {
      const h = harness({ order: async () => Promise.reject(e) });
      const r = await runCheckout(h.deps, INPUT, CTX);
      expect(r.kind, e.code).toBe(kind);
      expect(h.calls.save.length + h.calls.init + h.calls.present).toBe(0);
      if (r.kind === "error") expect(r.message).toMatch(/[a-zé]/i);
    }
  });

  it("réponse serveur malformée (HTTP 200) : invalid_response, aucune feuille, aucun identifiant, aucun secret dans le message", async () => {
    const bodies: unknown[] = [
      null, [], "ok", 42, {}, { orderId: 123 }, { orderId: "ord-12345678" },
      { orderId: "ord-12345678", intentType: "payment", totalCents: -1, holdScheduledFor: null, clientSecret: "s", customerId: "c", ephemeralKeySecret: "e" },
      { orderId: "ord-12345678", intentType: "payment", totalCents: 12.5, holdScheduledFor: null, clientSecret: "s", customerId: "c", ephemeralKeySecret: "e" },
      { orderId: "ord-12345678", intentType: "payment", totalCents: 1e12, holdScheduledFor: null, clientSecret: "s", customerId: "c", ephemeralKeySecret: "e" },
      { orderId: "ord-12345678", intentType: "payment", totalCents: "7600", holdScheduledFor: null, clientSecret: "s", customerId: "c", ephemeralKeySecret: "e" },
    ];
    for (const body of bodies) {
      const api = endpoints(createClientApi({ baseUrl: "https://staging.example.test", getToken: async () => "jeton", fetchImpl: async () => ({ ok: true, status: 200, json: async () => body }) }));
      const h = harness({ order: (i) => api.order(i) });
      const r = await runCheckout(h.deps, INPUT, CTX);
      expect(r.kind, JSON.stringify(body)).toBe("error");
      expect(h.calls.init + h.calls.present + h.calls.save.length).toBe(0);
    }
    // Corps non JSON (page HTML d'un pare-feu) avec statut 200.
    const html = endpoints(createClientApi({ baseUrl: "https://staging.example.test", getToken: async () => "jeton", fetchImpl: async () => ({ ok: true, status: 200, json: async () => Promise.reject(new SyntaxError("<html>")) }) }));
    const h = harness({ order: (i) => html.order(i) });
    expect((await runCheckout(h.deps, INPUT, CTX)).kind).toBe("error");
    expect(h.calls.init).toBe(0);
  });

  it("commande sans clientSecret / clé éphémère / customer : aucune feuille ; identifiant de commande invalide : aucune feuille ni mémorisation", async () => {
    const h0 = harness({ order: async () => ({ ...ORDER, payment: null }) });
    expect((await runCheckout(h0.deps, INPUT, CTX)).kind).toBe("error");
    expect(h0.calls.init + h0.calls.save.length).toBe(0);
    // Chaînes vides ou démesurées dans la réponse du serveur : refusées par l'analyse de la réponse (pas de feuille).
    for (const field of ["clientSecret", "customerId", "ephemeralKeySecret"]) {
      for (const value of ["", "x".repeat(501)]) {
        const wire = { orderId: "ord-12345678", intentType: "payment", totalCents: 7600, holdScheduledFor: null, clientSecret: "s", customerId: "c", ephemeralKeySecret: "e", [field]: value };
        const api = endpoints(createClientApi({ baseUrl: "https://staging.example.test", getToken: async () => "j", fetchImpl: async () => ({ ok: true, status: 200, json: async () => wire }) }));
        const h = harness({ order: (i) => api.order(i) });
        expect((await runCheckout(h.deps, INPUT, CTX)).kind, `${field}:${value.length}`).toBe("error");
        expect(h.calls.init + h.calls.save.length).toBe(0);
      }
    }
    for (const orderId of ["", "../x", "a b", "x".repeat(101)]) {
      const h = harness({ order: async () => ({ ...ORDER, orderId }) });
      expect((await runCheckout(h.deps, INPUT, CTX)).kind).toBe("error");
      expect(h.calls.init + h.calls.save.length).toBe(0);
    }
  });

  it("aucun secret de paiement dans aucun résultat du parcours, quel que soit le chemin", async () => {
    const outcomes: SheetOutcome[] = [{ status: "success" }, { status: "canceled" }, { status: "failed" }];
    for (const o of outcomes) {
      const r = await runCheckout(harness({}, o).deps, INPUT, CTX);
      expect(JSON.stringify(r)).not.toMatch(/ZZSECRET|ZZEPHEM|cus_1/);
    }
    // Les secrets ne vont que dans les paramètres de la feuille.
    expect(JSON.stringify(buildSheetParams(ORDER, CTX))).toMatch(/ZZSECRET/);
  });

  it("l'identifiant : regex stricte (pas de saut de ligne final, pas d'Unicode, pas de point)", () => {
    for (const v of ["abc\n", "abc\r", "a.b", "é", "ａｂｃ", "a/b", "a\\b", " abc", "abc ", "", "x".repeat(101)]) expect(isOrderId(v), JSON.stringify(v)).toBe(false);
    for (const v of ["abc", "ABC_def-123", "2f6c1d0e-0000-4000-8000-000000000000", "x".repeat(100)]) expect(isOrderId(v)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe("QA M4d : reprise et commande en attente", () => {
  const mkDeps = (pending: ReturnType<typeof createPendingOrderStore>, finalize: FinalizeDeps["finalize"]): FinalizeDeps => ({
    readPending: () => pending.read(),
    clearPending: () => pending.clear(),
    finalize,
  });
  const ok = { bookingId: "card_pi_1", reservationId: "CMD-ABC123", status: "searching", paymentStatus: "authorized" };

  it("changement de compte : le compte B ne voit, ne finalise et n'efface jamais la commande du compte A", async () => {
    const { data, store } = memory();
    await createPendingOrderStore(store, "A").save("ord-AAAAAAAA");
    const b = createPendingOrderStore(store, "B");
    const seen: string[] = [];
    expect(await finalizePending(mkDeps(b, async (id) => (seen.push(id), ok)), "resume")).toEqual({ kind: "none" });
    expect(seen).toEqual([]);
    await b.save("ord-BBBBBBBB");
    await b.clear();
    expect(data.get(PENDING_ORDER_KEY + "A")).toBe("ord-AAAAAAAA");
    // A revient : retrouve sa propre commande.
    const a = createPendingOrderStore(store, "A");
    expect(await finalizePending(mkDeps(a, async (id) => (seen.push(id), ok)), "resume")).toMatchObject({ kind: "done" });
    expect(seen).toEqual(["ord-AAAAAAAA"]);
  });

  it("identifiants de compte voisins (préfixes, caractères spéciaux) : clés disjointes", async () => {
    const { data, store } = memory();
    for (const uid of ["A", "AB", "A.B", "A/B", "a", "A B"]) await createPendingOrderStore(store, uid).save("ord-" + uid.replace(/[^A-Za-z]/g, "x"));
    expect(data.size).toBe(6);
    expect(await createPendingOrderStore(store, "A").read()).toBe("ord-A");
    expect(await createPendingOrderStore(store, "").read()).toBeNull();
  });

  it("valeur locale corrompue : jamais finalisée, jamais de plantage, y compris lecture qui échoue", async () => {
    const bad = ["", " ", "null", "undefined", "../../etc/passwd", "ord id", "x".repeat(101), "\u0000", "ord-1\n", '{"orderId":"ord-1"}', "<script>", "ord-1;rm", "ord-é", "0"];
    for (const value of bad) {
      const { store } = memory({ [PENDING_ORDER_KEY + "A"]: value });
      const p = createPendingOrderStore(store, "A");
      let calls = 0;
      const r = await finalizePending(mkDeps(p, async () => (calls++, ok)), "resume");
      // "0", "null", "undefined" sont des identifiants bien formés : ils partent au serveur, qui les refuse (404).
      if (["0", "null", "undefined"].includes(value)) expect(calls).toBe(1);
      else expect(r, JSON.stringify(value)).toEqual({ kind: "none" });
      if (!["0", "null", "undefined"].includes(value)) expect(calls).toBe(0);
    }
    const broken: KeyValueStore = { getItem: async () => Promise.reject(new Error("storage")), setItem: async () => Promise.reject(new Error("x")), removeItem: async () => Promise.reject(new Error("x")) };
    let calls = 0;
    expect(await finalizePending({ readPending: () => createPendingOrderStore(broken, "A").read(), clearPending: async () => undefined, finalize: async () => (calls++, ok) }, "resume")).toEqual({ kind: "none" });
    expect(calls).toBe(0);
  });

  it("reprise répétée : un seul appel serveur par tentative, identifiant conservé tant que provisoire, puis plus rien après succès", async () => {
    const { data, store } = memory();
    const p = createPendingOrderStore(store, "A");
    await p.save("ord-12345678");
    let calls = 0;
    let failing = true;
    const deps = mkDeps(p, async () => {
      calls++;
      if (failing) throw err(0, "network");
      return ok;
    });
    for (let i = 1; i <= 30; i++) {
      expect((await finalizePending(deps, "resume")).kind).toBe("retry");
      expect(calls).toBe(i);
      expect(data.get(PENDING_ORDER_KEY + "A")).toBe("ord-12345678");
    }
    failing = false;
    expect(await finalizePending(deps, "resume")).toMatchObject({ kind: "done" });
    expect(await finalizePending(deps, "resume")).toEqual({ kind: "none" });
    expect(await finalizePending(deps, "afterPayment")).toEqual({ kind: "none" });
    expect(calls).toBe(31);
    expect(data.size).toBe(0);
  });

  it("finalize qui échoue en boucle avec des codes variés : retry tant que provisoire, abandon dès qu'il est définitif", async () => {
    const transient = [err(0, "network"), err(0, "timeout"), err(500, "server_error"), err(502, "payment_provider_failed"), err(503, "payment_unavailable"), err(429, "rate_limited"), err(409, "in_progress"), err(401, "unauthenticated"), err(200, "invalid_response"), new Error("x"), "texte", null];
    for (const e of transient) {
      const { data, store } = memory();
      const p = createPendingOrderStore(store, "A");
      await p.save("ord-12345678");
      expect((await finalizePending(mkDeps(p, async () => Promise.reject(e)), "afterPayment")).kind).toBe("retry");
      expect(data.size).toBe(1);
    }
    for (const code of ["order_not_found", "payment_rejected", "date_in_past", "order_inconsistent"]) {
      const { data, store } = memory();
      const p = createPendingOrderStore(store, "A");
      await p.save("ord-12345678");
      expect((await finalizePending(mkDeps(p, async () => Promise.reject(err(409, code))), "afterPayment")).kind).toBe("dropped");
      expect(data.size).toBe(0);
    }
  });

  it("finalisation réussie mais effacement impossible : toujours « done » (jamais d'erreur affichée), la reprise suivante est idempotente côté serveur", async () => {
    let calls = 0;
    const deps: FinalizeDeps = { readPending: async () => "ord-12345678", clearPending: async () => Promise.reject(new Error("disk")), finalize: async () => (calls++, ok) };
    expect(await finalizePending(deps, "resume")).toMatchObject({ kind: "done" });
    expect(await finalizePending(deps, "resume")).toMatchObject({ kind: "done" });
    expect(calls).toBe(2);
  });

  it("déconnexion et suppression du compte : l'identifiant du compte est effacé (session.tsx), à chaque chemin de sortie", () => {
    const s = read("src", "session.tsx");
    expect(s).toMatch(/AsyncStorage\.removeItem\(PENDING_ORDER_KEY \+ uid\)/);
    // signOut et closeLocalSession effacent après la déconnexion Firebase ; changement d'uid efface l'ancien compte.
    expect(s).toMatch(/await signOutEverywhere\(\);\s*await clearLocalUserData\(uid\);/);
    expect(s).toMatch(/void clearLocalUserData\(previousUid\)/);
    const closeLocal = /const closeLocalSession[\s\S]*?\n {2}\}, \[\]\);/.exec(s)?.[0] ?? "";
    expect(closeLocal).toMatch(/clearLocalUserData\(uid\)/);
    expect(closeLocal).toMatch(/const uid = getFirebaseAuth\(\)\.currentUser\?\.uid;/);
    const a = read("src", "AccountActions.tsx");
    expect(a).toMatch(/await deleteAccountOnServer\(user, appleRevocation\);\s*await closeLocalSession\(\);/);
  });

  it("la clé du stockage n'est référencée que par le magasin et la session ; seul l'identifiant est écrit (aucun secret ni montant)", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const f = join(dir, n);
        if (statSync(f).isDirectory()) {
          if (!["node_modules", "dist", "tests", ".expo"].includes(n)) walk(f);
        } else if (/\.(ts|tsx|js)$/.test(n) && read(f.slice(ROOT.length + 1)).includes("PENDING_ORDER_KEY")) hits.push(f.slice(ROOT.length + 1).replace(/\\/g, "/"));
      }
    };
    walk(ROOT);
    expect(hits.sort()).toEqual(["src/constants.ts", "src/payment/pendingOrder.ts", "src/session.tsx"]);
    const p = read("src", "payment", "pendingOrder.ts");
    expect(p).not.toMatch(/clientSecret|ephemeral|totalCents|amount/i);
  });
});

describe("QA M4d : défauts constatés, corrigés (aller-retour 1)", () => {
  it("CORRIGÉ course déconnexion : l'identifiant du compte A subsiste après sa déconnexion si la commande répond après", async () => {
    const { data, store } = memory();
    let current = true; // le compte A est toujours connecté
    const p = createPendingOrderStore(store, "A", () => current);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness({ order: async () => (await gate, ORDER), savePending: (id) => p.save(id), clearPending: () => p.clear() }, { status: "failed" });
    const running = runCheckout(h.deps, INPUT, CTX);
    current = false; // déconnexion : le compte A n'est plus le compte courant
    await p.clear();
    release();
    await running;
    expect(data.size).toBe(0);
  });

  it("CORRIGÉ finalize : une réponse 200 sans identifiant de réservation ne doit pas valoir « confirmé » (l'identifiant en attente serait perdu)", () => {
    expect(() => parseOrderFinalized({ bookingId: "", reservationId: "", status: "searching", paymentStatus: "authorized" })).toThrow();
  });

  it("CORRIGÉ finalize : après paiement, un 403/404 sans code connu (pare-feu, déploiement en cours) ne doit pas effacer l'identifiant", async () => {
    for (const e of [err(403, "invalid_request"), err(404, "invalid_request")]) {
      const mem = memory();
      const p = createPendingOrderStore(mem.store, "A");
      await p.save("ord-12345678");
      const r = await finalizePending({ readPending: () => p.read(), clearPending: () => p.clear(), finalize: async () => Promise.reject(e) }, "afterPayment");
      expect(r.kind).toBe("retry");
      expect(mem.data.size).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("QA M4d : garde des clés Stripe", () => {
  const VARIANTS = ["staging", "prod", "", undefined, "production", "PROD", " Staging ", "dev", null];
  const SECRETS = ["sk_test_abc123", "sk_live_abc123", "rk_live_abc123", "rk_test_abc123", "whsec_abc123", "pk_live_", "pk_test_", "PK_LIVE_abc", "pk_live_abc\npk_live_def", "pk-live-abc", "pk_live abc", "pk_test_abc/def", "https://pk_test_abc", "sk_live_pk_test_abc", "pk_prod_abc", "pk_live_abc​", "pk_live_ａｂｃ", "undefined", "null", "[object Object]"];

  it("toute valeur qui n'est pas une clé publiable est refusée, quelle que soit la variante, sans jamais citer la valeur", () => {
    for (const variant of VARIANTS) {
      for (const key of SECRETS) {
        const problems = stripeKeyProblems({ variant, publishableKey: key });
        expect(problems.length, `${variant} ${key}`).toBeGreaterThan(0);
        for (const p of problems) {
          if (key.length > 10) expect(p).not.toContain(key.trim());
          expect(p).not.toMatch(/sk_(live|test)_|whsec_abc/);
        }
      }
    }
  });

  it("types inattendus (nombre, objet, tableau, booléen) : refusés", () => {
    for (const k of [123, {}, true]) expect(stripeKeyProblems({ variant: "staging", publishableKey: k as never }).length).toBeGreaterThan(0);
  });

  it("pk_live_ refusée partout sauf variante prod (variante inconnue, vide, absente, majuscules à part)", () => {
    for (const variant of ["staging", "", undefined, null, "production", "dev", "preview", " staging", "stagingprod"]) {
      expect(stripeKeyProblems({ variant, publishableKey: "pk_live_abc123" }).length, String(variant)).toBe(1);
    }
    expect(stripeKeyProblems({ variant: "prod", publishableKey: "pk_live_abc123" })).toEqual([]);
    expect(stripeKeyProblems({ variant: "prod", publishableKey: "  pk_live_abc123\n" })).toEqual([]);
  });

  it("clé absente (vide, espaces, undefined, null) : aucun problème dans les deux variantes ; pk_test_ : staging seulement (la variante prod l'exige en pk_live_)", () => {
    for (const variant of ["staging", "prod"]) for (const key of ["", "   ", undefined, null]) expect(stripeKeyProblems({ variant, publishableKey: key as never })).toEqual([]);
    expect(stripeKeyProblems({ variant: "staging", publishableKey: "pk_test_abc123" })).toEqual([]);
    expect(stripeKeyProblems({ variant: "prod", publishableKey: "pk_test_abc123" })).toHaveLength(1);
    expect(stripeKeyProblems({ variant: "prod", publishableKey: "pk_live_abc123" })).toEqual([]);
  });

  describe("app.config", () => {
    const VARS = ["APP_VARIANT", "EAS_BUILD_PROFILE", "EAS_PROJECT_ID", "EXPO_PUBLIC_API_BASE_URL", "EXPO_PUBLIC_FIREBASE_API_KEY", "EXPO_PUBLIC_FIREBASE_PROJECT_ID", "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN", "EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET", "EXPO_PUBLIC_FIREBASE_APP_ID", "EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID", "EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID", "EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY"];
    const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
    afterEach(() => {
      for (const k of VARS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
    });
    const STAGING = { APP_VARIANT: "staging", EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto-staging-1dec9", EXPO_PUBLIC_API_BASE_URL: "https://izymoto-staging.vercel.app", EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto-staging-1dec9.firebaseapp.com" };
    const PROD = {
      APP_VARIANT: "prod", EAS_BUILD_PROFILE: "production", EAS_PROJECT_ID: "eas-1", EXPO_PUBLIC_API_BASE_URL: "https://izymoto.com", EXPO_PUBLIC_FIREBASE_API_KEY: "k",
      EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto", EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto.firebaseapp.com", EXPO_PUBLIC_FIREBASE_APP_ID: "app",
      EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: "w.apps.googleusercontent.com", EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: "i.apps.googleusercontent.com",
    };
    const build = (env: Record<string, string>, key?: string) => {
      for (const k of VARS) delete process.env[k];
      Object.assign(process.env, env);
      if (key !== undefined) process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY = key;
      return appConfig({ config: {} } as never);
    };

    it("clés secrètes ou live collées en staging : configuration refusée, le message ne répète jamais la clé", () => {
      for (const key of ["sk_live_SECRETVALUE1", "sk_test_SECRETVALUE1", "rk_live_SECRETVALUE1", "whsec_SECRETVALUE1", "pk_live_SECRETVALUE1"]) {
        let message = "";
        try {
          build(STAGING, key);
        } catch (e) {
          message = (e as Error).message;
        }
        expect(message, key).toMatch(/Configuration refusée/);
        expect(message).not.toContain("SECRETVALUE1");
      }
    });

    it("variante prod : pk_live_ acceptée ; sk_/rk_/whsec_ refusées ; clé absente refusée pour le profil production", () => {
      expect(() => build(PROD, "pk_live_abc123")).not.toThrow();
      for (const key of ["sk_live_SECRETVALUE1", "rk_live_SECRETVALUE1", "whsec_SECRETVALUE1"]) expect(() => build(PROD, key)).toThrow(/Configuration refusée/);
      expect(() => build(PROD)).toThrow(/EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY/);
      expect(() => build(PROD, "")).toThrow(/EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY/);
    });

    it("la clé n'apparaît nulle part dans la configuration publique (extra, plugins, variables, JSON entier), en staging comme en prod", () => {
      const staging = JSON.stringify(build(STAGING, "pk_test_PUBKEYVALUE9"));
      const prod = JSON.stringify(build(PROD, "pk_live_PUBKEYVALUE9"));
      for (const json of [staging, prod]) {
        expect(json).not.toContain("PUBKEYVALUE9");
        expect(json).not.toMatch(/EXPO_PUBLIC_STRIPE/);
        expect(json).not.toMatch(/\b(sk|rk)_(live|test)_|whsec_/);
      }
    });

    it("plugin de lint en tête et plugin Stripe présent dans les deux variantes ; production sans clé : jamais de configuration", () => {
      for (const [env, key] of [[STAGING, "pk_test_abc"], [PROD, "pk_live_abc"]] as const) {
        const plugins = build(env, key).plugins as unknown[];
        expect(plugins[0]).toBe("./plugins/withReleaseLintDisabled");
        expect(plugins).toContainEqual(["@stripe/stripe-react-native", { enableGooglePay: true }]);
      }
      expect(() => build({ ...STAGING, APP_VARIANT: "staging", EAS_BUILD_PROFILE: "production" }, "pk_test_abc")).toThrow();
    });

    it("la liste des variables obligatoires de production contient la clé Stripe ; pk_live_ avec profil preview/development refusée", () => {
      expect(read("app.config.ts")).toMatch(/REQUIRED_FOR_PRODUCTION = \[[\s\S]*"EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY"[\s\S]*\]/);
      for (const profile of ["preview", "development"]) {
        expect(() => build({ ...STAGING, EAS_BUILD_PROFILE: profile }, "pk_live_abc123")).toThrow();
      }
    });
  });

  it("lancement : le contrôle de la clé précède le fournisseur Stripe ; la clé ne vient que de stripeConfig ; l'écran de refus n'affiche que les messages du garde", () => {
    const layout = read("app", "_layout.tsx");
    const guard = layout.indexOf("stripeKeyProblems({ variant: extra?.appVariant, publishableKey: STRIPE_PUBLISHABLE_KEY })");
    const refuse = layout.indexOf("if (forbidden.length > 0)");
    const provider = layout.indexOf("<StripeProvider publishableKey");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(refuse);
    expect(refuse).toBeLessThan(provider);
    expect(layout.match(/<StripeProvider/g)).toHaveLength(1);
    expect(layout).not.toMatch(/process\.env\.EXPO_PUBLIC_STRIPE/);
    expect(read("src", "payment", "stripeConfig.ts")).toMatch(/process\.env\.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY \?\? ""\)\.trim\(\)/);
    expect(layout).not.toMatch(/<(Body|Title|Text)[^>]*>[^<]*STRIPE_PUBLISHABLE_KEY/);
  });

  it("aucune clé secrète Stripe littérale ni variable de clé secrète dans le code, la configuration ou eas.json de l'appli Client et du package partagé", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const f = join(dir, n);
        if (statSync(f).isDirectory()) {
          if (!["node_modules", "dist", "tests", ".expo", "android", "ios"].includes(n)) walk(f);
        } else if (/\.(ts|tsx|js|json|mjs|cjs)$/.test(n) && n !== "package-lock.json") files.push(f);
      }
    };
    walk(ROOT);
    walk(join(ROOT, "..", "..", "packages"));
    expect(files.length).toBeGreaterThan(20);
    for (const f of files) {
      const c = readFileSync(f, "utf8");
      expect(c, f).not.toMatch(/\b(sk|rk)_(live|test)_[A-Za-z0-9]{6,}/);
      expect(c, f).not.toMatch(/whsec_[A-Za-z0-9]{6,}/);
      expect(c, f).not.toMatch(/EXPO_PUBLIC_STRIPE_SECRET|EXPO_PUBLIC_[A-Z_]*(SECRET|WEBHOOK)/);
      expect(c, f).not.toMatch(/\bpk_live_[A-Za-z0-9]{6,}/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("QA M4d : montants, l'appli n'envoie jamais que le prix affiché", () => {
  function mock(body: unknown = ORDER_WIRE) {
    const calls: { url: string; init: Parameters<FetchImpl>[1] }[] = [];
    const api = endpoints(createClientApi({ baseUrl: "https://staging.example.test", getToken: async () => "jeton-A", fetchImpl: async (url, init) => (calls.push({ url, init }), { ok: true, status: 200, json: async () => body }) }));
    return { api, calls };
  }
  const ORDER_WIRE = { orderId: "ord-12345678", intentType: "payment", totalCents: 7600, holdScheduledFor: null, clientSecret: "pi_1_secret_x", customerId: "cus_1", ephemeralKeySecret: "ek_test_1", paymentIntentId: "pi_1", currency: "EUR" };

  it("corps de POST /orders : exactement quoteId + expectedTotalCents (+ note, luggage si renseignés) ; tout champ supplémentaire de l'appelant est écarté", async () => {
    const m = mock();
    const hostile = { quoteId: "q-1", expectedTotalCents: 7600, totalCents: 1, amount: 1, price: 1, prix: 1, uid: "autre", userId: "autre", customerId: "cus_evil", paymentIntentId: "pi_evil", setupIntentId: "seti_evil", orderId: "x", status: "paid", driverId: "d", currency: "USD", intentType: "setup" };
    await m.api.order(hostile as never);
    const body = JSON.parse(m.calls[0]!.init.body!);
    expect(Object.keys(body).sort()).toEqual(["expectedTotalCents", "quoteId"]);
    expect(body).toEqual({ quoteId: "q-1", expectedTotalCents: 7600 });
    expect(m.calls[0]!.url).toBe("https://staging.example.test/api/client/orders");
    expect(m.calls[0]!.init.method).toBe("POST");
    expect(m.calls[0]!.init.headers.Authorization).toBe("Bearer jeton-A");
    expect(Object.keys(m.calls[0]!.init.headers).sort()).toEqual(["Accept", "Authorization", "Content-Type"]);
  });

  it("avec options : seulement note et bagages en plus ; note vide et 0 bagage omis ; le prix affiché part tel quel (aucun arrondi ni calcul)", async () => {
    const m = mock();
    await m.api.order({ quoteId: "q-1", expectedTotalCents: 9600, note: "Interphone", luggage: 2 });
    await m.api.order({ quoteId: "q-2", expectedTotalCents: 5000, note: "", luggage: 0 });
    expect(JSON.parse(m.calls[0]!.init.body!)).toEqual({ quoteId: "q-1", expectedTotalCents: 9600, note: "Interphone", luggage: 2 });
    expect(JSON.parse(m.calls[1]!.init.body!)).toEqual({ quoteId: "q-2", expectedTotalCents: 5000 });
  });

  it("le prix du parcours Commander traverse sans transformation (valeurs limites)", async () => {
    for (const cents of [0, 1, 5000, 7600, 1_000_000]) {
      const h = harness();
      await runCheckout(h.deps, { quoteId: "q", expectedTotalCents: cents }, CTX);
      expect(h.calls.orderInputs[0]!.expectedTotalCents).toBe(cents);
    }
  });

  it("finalize : aucun corps utile (objet vide), aucun montant, aucun identifiant de compte ; le Bearer est celui du compte courant", async () => {
    const m = mock({ bookingId: "card_pi_1", reservationId: "CMD-ABC123", status: "searching", paymentStatus: "authorized" });
    await m.api.finalizeOrder("ord-12345678");
    expect(JSON.parse(m.calls[0]!.init.body!)).toEqual({});
    expect(m.calls[0]!.url).toMatch(/\/api\/client\/orders\/ord-12345678\/finalize$/);
    expect(m.calls[0]!.url).not.toContain("?");
    expect(m.calls[0]!.init.headers.Authorization).toBe("Bearer jeton-A");
  });

  it("finalize : identifiants suspects refusés avant tout appel réseau", async () => {
    const m = mock();
    for (const id of ["../admin", "a/b", "a?x=1", "a#b", "a b", "", "x".repeat(101), "a%2Fb", "a\n"]) await expect(m.api.finalizeOrder(id)).rejects.toThrow();
    expect(m.calls).toHaveLength(0);
  });

  it("le montant du serveur dans la réponse de commande n'est jamais renvoyé au serveur : price_changed ne réinjecte pas newTotalCents", async () => {
    const h = harness({ order: async (i) => (h.calls.orderInputs.push(i), Promise.reject(err(409, "price_changed", { newTotalCents: 9999 }))) });
    await runCheckout(h.deps, INPUT, CTX);
    await runCheckout(h.deps, h.calls.orderInputs[0]!, CTX);
    expect(h.calls.orderInputs.map((i) => i.expectedTotalCents)).toEqual([7600, 7600]);
    const prop = read("app", "proposition.tsx");
    const uses = prop.split("\n").filter((l) => l.includes("newTotalCents"));
    expect(uses.every((l) => /formatCents\(result\.newTotalCents\)|result\.newTotalCents !== null/.test(l))).toBe(true);
  });

  it("proposition.tsx : l'appel à start() ne transmet que quoteId, note, luggage et le prix du devis du serveur", () => {
    const prop = read("app", "proposition.tsx");
    const m = /await start\(\{([^}]*)\}\)/.exec(prop);
    expect(m).not.toBeNull();
    const keys = m![1]!.split(",").map((s) => s.trim().split(":")[0]!.trim());
    expect(keys).toEqual(["quoteId", "note", "luggage", "expectedTotalCents"]);
    expect(m![1]).toMatch(/expectedTotalCents: quote\.price\.totalCents/);
  });

  it("aucun calcul de montant dans le code de paiement (ni multiplication, ni division, ni arrondi, ni taux)", () => {
    for (const f of ["checkout.ts", "finalize.ts", "pendingOrder.ts", "useCheckout.ts", "lastBooking.ts"]) {
      const c = read("src", "payment", f).replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(c, f).not.toMatch(/Math\.(round|floor|ceil|trunc)|\*\s*100|\/\s*100|toFixed|parseFloat|\b(commission|tva|vat)\b/i);
    }
  });

  it("paramètres de la PaymentSheet : aucun montant ni prix ; devise EUR fixe ; seuls les secrets du serveur sont transmis", () => {
    const p = buildSheetParams({ ...ORDER, totalCents: 1 }, CTX)!;
    expect(JSON.stringify(p)).not.toMatch(/amount|total|price|prix|\b1\b/i);
    expect(p.googlePay).toEqual({ merchantCountryCode: "FR", currencyCode: "EUR", testEnv: true });
  });
});
