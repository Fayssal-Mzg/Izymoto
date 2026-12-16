// Lot M4d : paiement (PaymentSheet), finalisation, reprise, garde de la clé Stripe.
import { afterEach, describe, expect, it } from "vitest";
import appConfig from "../app.config";
import { stripeKeyProblems } from "../config-guard";
import { createClientApi, type FetchImpl } from "../src/api/client";
import { endpoints } from "../src/api/endpoints";
import { ClientApiError } from "../src/api/errors";
import { PENDING_ORDER_KEY } from "../src/constants";
import {
  CARD_FAILED_MESSAGE,
  SHEET_UNAVAILABLE_MESSAGE,
  buildSheetParams,
  classifyOrderError,
  createSingleFlight,
  runCheckout,
  type CheckoutDeps,
  type CheckoutInput,
  type SheetOutcome,
} from "../src/payment/checkout";
import { classifyFinalizeError, finalizePending, type FinalizeDeps } from "../src/payment/finalize";
import { createPendingOrderStore, type KeyValueStore } from "../src/payment/pendingOrder";
import type { OrderStarted } from "../src/api/types";

const INPUT: CheckoutInput = { quoteId: "q-1", expectedTotalCents: 7600, luggage: 1, note: "Interphone" };
const CTX = { returnURL: "izymoto-client-staging://stripe-redirect", testEnv: true };
const ORDER: OrderStarted = {
  orderId: "ord-12345678",
  intentType: "payment",
  totalCents: 7600,
  holdScheduledFor: null,
  payment: { clientSecret: "pi_1_secret_x", customerId: "cus_1", ephemeralKeySecret: "ek_test_1" },
};
const err = (status: number, code: string, extra: Record<string, unknown> = {}) => new ClientApiError(status, code, "", extra);

function fakeDeps(over: Partial<CheckoutDeps> & { outcome?: SheetOutcome; initOk?: boolean } = {}) {
  const log: string[] = [];
  const pending: string[] = [];
  const deps: CheckoutDeps = {
    order: async () => {
      log.push("order");
      return ORDER;
    },
    initSheet: async () => {
      log.push("init");
      return { ok: over.initOk ?? true };
    },
    presentSheet: async () => {
      log.push("present");
      return over.outcome ?? { status: "success" };
    },
    savePending: async (id) => {
      log.push("save");
      pending.push(id);
    },
    clearPending: async () => {
      log.push("clear");
      pending.length = 0;
    },
  };
  if (over.order) deps.order = over.order;
  if (over.presentSheet) deps.presentSheet = over.presentSheet;
  return { deps, log, pending };
}

describe("paramètres de la PaymentSheet", () => {
  it("carte enregistrée réutilisable, Google Pay FR/EUR, pas de moyens différés, retour sur le schéma", () => {
    expect(buildSheetParams(ORDER, CTX)).toEqual({
      merchantDisplayName: "Izymoto",
      customerId: "cus_1",
      customerEphemeralKeySecret: "ek_test_1",
      paymentIntentClientSecret: "pi_1_secret_x",
      allowsDelayedPaymentMethods: false,
      returnURL: "izymoto-client-staging://stripe-redirect",
      googlePay: { merchantCountryCode: "FR", currencyCode: "EUR", testEnv: true },
    });
  });
  it("intentType setup : setupIntentClientSecret, jamais paymentIntentClientSecret", () => {
    const p = buildSheetParams({ ...ORDER, intentType: "setup" }, CTX)!;
    expect(p).toHaveProperty("setupIntentClientSecret", "pi_1_secret_x");
    expect(p).not.toHaveProperty("paymentIntentClientSecret");
  });
  it("production : Google Pay hors mode test ; paramètres absents : aucune feuille", () => {
    expect(buildSheetParams(ORDER, { ...CTX, testEnv: false })!.googlePay.testEnv).toBe(false);
    expect(buildSheetParams({ ...ORDER, payment: null }, CTX)).toBeNull();
  });
});

describe("parcours Commander", () => {
  it("succès : commande, feuille, identifiant mémorisé avant la feuille, résultat « paid »", async () => {
    const { deps, log, pending } = fakeDeps();
    expect(await runCheckout(deps, INPUT, CTX)).toEqual({ kind: "paid", orderId: "ord-12345678" });
    expect(log).toEqual(["order", "save", "init", "present"]);
    expect(pending).toEqual(["ord-12345678"]);
  });
  it("le prix affiché part tel quel dans la commande (le serveur recalcule)", async () => {
    let received: CheckoutInput | undefined;
    const { deps } = fakeDeps({
      order: async (i) => {
        received = i;
        return ORDER;
      },
    });
    await runCheckout(deps, INPUT, CTX);
    expect(received).toEqual(INPUT);
  });
  it("annulation par le client : rien d'affiché, identifiant effacé", async () => {
    const { deps, pending } = fakeDeps({ outcome: { status: "canceled" } });
    expect(await runCheckout(deps, INPUT, CTX)).toEqual({ kind: "canceled" });
    expect(pending).toEqual([]);
  });
  it("échec de carte : message court, identifiant conservé (finalisation de secours)", async () => {
    const { deps, pending } = fakeDeps({ outcome: { status: "failed" } });
    expect(await runCheckout(deps, INPUT, CTX)).toEqual({ kind: "card_failed", message: CARD_FAILED_MESSAGE });
    expect(pending).toEqual(["ord-12345678"]);
  });
  it("feuille impossible à initialiser : message, identifiant effacé, pas d'ouverture", async () => {
    const { deps, log, pending } = fakeDeps({ initOk: false });
    expect(await runCheckout(deps, INPUT, CTX)).toEqual({ kind: "error", message: SHEET_UNAVAILABLE_MESSAGE });
    expect(log).not.toContain("present");
    expect(pending).toEqual([]);
  });
  it("exception de la feuille : traitée comme un échec, jamais propagée, aucun secret dans le résultat", async () => {
    const { deps } = fakeDeps({ presentSheet: async () => Promise.reject(new Error("boom pi_1_secret_x")) });
    const result = await runCheckout(deps, INPUT, CTX);
    expect(result.kind).toBe("card_failed");
    expect(JSON.stringify(result)).not.toMatch(/secret/);
  });
  it("réponse sans paramètres de paiement : erreur, aucune feuille", async () => {
    const { deps, log } = fakeDeps({ order: async () => ({ ...ORDER, payment: null }) });
    expect((await runCheckout(deps, INPUT, CTX)).kind).toBe("error");
    expect(log).not.toContain("init");
  });
});

describe("erreurs de la commande", () => {
  const run = (e: unknown) => runCheckout(fakeDeps({ order: async () => Promise.reject(e) }).deps, INPUT, CTX);
  it("price_changed : nouveau prix du serveur à réafficher (montant ignoré s'il est absurde)", async () => {
    expect(await run(err(409, "price_changed", { newTotalCents: 9600, previousTotalCents: 7600 }))).toEqual({ kind: "price_changed", newTotalCents: 9600 });
    expect(await run(err(409, "price_changed", { newTotalCents: "gratuit" }))).toEqual({ kind: "price_changed", newTotalCents: null });
    expect(await run(err(409, "price_changed", { newTotalCents: -5 }))).toEqual({ kind: "price_changed", newTotalCents: null });
  });
  it("quote_expired / quote_used / quote_not_found : refaire le devis", async () => {
    for (const code of ["quote_expired", "quote_used", "quote_not_found"]) expect(await run(err(409, code))).toEqual({ kind: "quote_stale" });
  });
  it("already_authorized : finalisation de la commande existante, identifiant mémorisé, aucune feuille", async () => {
    const { deps, log, pending } = fakeDeps({ order: async () => Promise.reject(err(409, "already_authorized", { orderId: "ord-99999999" })) });
    expect(await runCheckout(deps, INPUT, CTX)).toEqual({ kind: "paid", orderId: "ord-99999999" });
    expect(pending).toEqual(["ord-99999999"]);
    expect(log).not.toContain("present");
  });
  it("already_authorized sans identifiant exploitable : message, rien n'est finalisé", async () => {
    expect((await run(err(409, "already_authorized", { orderId: "../x" }))).kind).toBe("error");
    expect((await run(err(409, "already_authorized"))).kind).toBe("error");
  });
  it("phone_not_verified, invalid_address", async () => {
    expect(await run(err(409, "phone_not_verified"))).toEqual({ kind: "phone_not_verified" });
    expect(await run(err(400, "invalid_address"))).toEqual({ kind: "invalid_address" });
  });
  it("payment_unavailable, 502, réseau : message français court", async () => {
    expect(classifyOrderError(err(503, "payment_unavailable"))).toEqual({ kind: "error", message: "Paiement indisponible pour le moment. Réessayez plus tard." });
    const r = classifyOrderError(err(502, "payment_provider_failed"));
    expect(r.kind === "error" && r.message).toMatch(/indisponible/);
    expect(classifyOrderError(err(0, "network")).kind).toBe("error");
    expect(classifyOrderError(new Error("x")).kind).toBe("error");
  });
});

describe("un seul parcours à la fois", () => {
  it("double appui : le second est ignoré tant que le premier n'est pas fini ; nouvel appel possible après", async () => {
    const flight = createSingleFlight();
    let orders = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = flight.run(async () => {
      orders++;
      await gate;
      return "a";
    });
    expect(flight.busy).toBe(true);
    expect(
      await flight.run(async () => {
        orders++;
        return "b";
      })
    ).toBeNull();
    release();
    expect(await first).toBe("a");
    expect(orders).toBe(1);
    expect(flight.busy).toBe(false);
    expect(await flight.run(async () => "c")).toBe("c");
  });
  it("le verrou est libéré après une exception", async () => {
    const flight = createSingleFlight();
    await expect(flight.run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(flight.busy).toBe(false);
  });
});

describe("finalisation et reprise", () => {
  function setup(over: Partial<FinalizeDeps> & { pending?: string | null } = {}) {
    const state = { pending: over.pending === undefined ? "ord-12345678" : over.pending, calls: [] as string[] };
    const d: FinalizeDeps = {
      readPending: async () => state.pending,
      clearPending: async () => {
        state.pending = null;
      },
      finalize:
        over.finalize ??
        (async (id) => {
          state.calls.push(id);
          return { bookingId: "card_pi_1", reservationId: "CMD-ABC123", status: "searching", paymentStatus: "authorized" };
        }),
    };
    return { d, state };
  }
  const failing = (e: unknown) => setup({ finalize: async () => Promise.reject(e) });

  it("succès : réservation lue, identifiant effacé", async () => {
    const t = setup();
    expect(await finalizePending(t.d, "afterPayment")).toEqual({ kind: "done", reservationId: "CMD-ABC123", bookingId: "card_pi_1" });
    expect(t.state.calls).toEqual(["ord-12345678"]);
    expect(t.state.pending).toBeNull();
  });
  it("rien en attente (ou valeur corrompue) : aucun appel", async () => {
    for (const pending of [null, "../../x", ""]) {
      const t = setup({ pending });
      expect(await finalizePending(t.d, "resume")).toEqual({ kind: "none" });
      expect(t.state.calls).toEqual([]);
    }
  });
  it("coupure réseau / 5xx / finalisation en cours : réessayer, identifiant conservé", async () => {
    for (const e of [err(0, "network"), err(0, "timeout"), err(500, "server_error"), err(429, "rate_limited"), err(409, "in_progress")]) {
      const t = failing(e);
      expect((await finalizePending(t.d, "resume")).kind).toBe("retry");
      expect(t.state.pending).toBe("ord-12345678");
    }
  });
  it("payment_not_authorized : réessayer juste après un paiement, abandon silencieux à la reprise", async () => {
    const e = err(409, "payment_not_authorized", { stripeStatus: "requires_payment_method" });
    const after = failing(e);
    expect((await finalizePending(after.d, "afterPayment")).kind).toBe("retry");
    expect(after.state.pending).toBe("ord-12345678");
    const resume = failing(e);
    expect(await finalizePending(resume.d, "resume")).toEqual({ kind: "dropped", message: null });
    expect(resume.state.pending).toBeNull();
  });
  it("refus définitifs : identifiant effacé, message pour payment_rejected, date_in_past, order_inconsistent", async () => {
    const cases: [string, RegExp | null][] = [
      ["order_not_found", null],
      ["payment_rejected", /refusé/],
      ["date_in_past", /passé/],
      ["order_inconsistent", /Contactez-nous/],
    ];
    for (const [code, message] of cases) {
      const t = failing(err(409, code));
      const r = await finalizePending(t.d, "afterPayment");
      expect(r.kind).toBe("dropped");
      if (message) expect(r.kind === "dropped" && r.message).toMatch(message);
      expect(t.state.pending).toBeNull();
    }
  });
  it("erreur inconnue non réseau : retry ; code inconnu 4xx : abandon", () => {
    expect(classifyFinalizeError(new Error("x"), "resume").kind).toBe("retry");
    expect(classifyFinalizeError(err(400, "autre"), "resume")).toEqual({ kind: "dropped", message: null });
    // Après un paiement, un code inconnu ne supprime jamais l'identifiant.
    for (const status of [400, 403, 404, 409]) expect(classifyFinalizeError(err(status, "inconnu"), "afterPayment").kind).toBe("retry");
    // À la reprise, 403 / 404 sans code connu : réessayer aussi.
    for (const status of [403, 404]) expect(classifyFinalizeError(err(status, "invalid_request"), "resume").kind).toBe("retry");
  });
});

describe("stockage de la commande en attente", () => {
  const memory = () => {
    const data = new Map<string, string>();
    const store: KeyValueStore = {
      getItem: async (k) => data.get(k) ?? null,
      setItem: async (k, v) => {
        data.set(k, v);
      },
      removeItem: async (k) => {
        data.delete(k);
      },
    };
    return { data, store };
  };
  it("seul l'identifiant est écrit, sous une clé propre au compte ; un autre compte ne le voit pas", async () => {
    const { data, store } = memory();
    await createPendingOrderStore(store, "uidA").save("ord-12345678");
    expect([...data.entries()]).toEqual([[PENDING_ORDER_KEY + "uidA", "ord-12345678"]]);
    expect(await createPendingOrderStore(store, "uidB").read()).toBeNull();
    expect(await createPendingOrderStore(store, "uidA").read()).toBe("ord-12345678");
    await createPendingOrderStore(store, "uidA").clear();
    expect(data.size).toBe(0);
  });
  it("identifiant mal formé : ni écrit ni relu", async () => {
    const { data, store } = memory();
    const s = createPendingOrderStore(store, "uidA");
    await s.save("a b/../c");
    expect(data.size).toBe(0);
    data.set(PENDING_ORDER_KEY + "uidA", "x y");
    expect(await s.read()).toBeNull();
  });
});

describe("endpoint finalize", () => {
  const mock = (status: number, body: unknown) => {
    const calls: { url: string; init: Parameters<FetchImpl>[1] }[] = [];
    const fetchImpl: FetchImpl = async (url, init) => {
      calls.push({ url, init });
      return { ok: status < 300, status, json: async () => body };
    };
    return { calls, e: endpoints(createClientApi({ baseUrl: "https://staging.example.test", getToken: async () => "jeton", fetchImpl })) };
  };
  it("POST sans identifiant de compte, jeton Bearer, corps vide, réponse lue", async () => {
    const m = mock(200, { bookingId: "card_pi_1", reservationId: "CMD-ABC123", status: "searching", paymentStatus: "authorized" });
    expect(await m.e.finalizeOrder("ord-12345678")).toMatchObject({ reservationId: "CMD-ABC123" });
    expect(m.calls[0]!.url).toBe("https://staging.example.test/api/client/orders/ord-12345678/finalize");
    expect(m.calls[0]!.init.method).toBe("POST");
    expect(m.calls[0]!.init.headers.Authorization).toBe("Bearer jeton");
    expect(JSON.parse(m.calls[0]!.init.body!)).toEqual({});
  });
  it("identifiant suspect refusé avant tout appel ; réponse mal formée refusée", async () => {
    const m = mock(200, {});
    await expect(m.e.finalizeOrder("../admin")).rejects.toThrow();
    expect(m.calls).toHaveLength(0);
    await expect(m.e.finalizeOrder("ord-12345678")).rejects.toMatchObject({ code: "invalid_response" });
  });
  it("409 payment_not_authorized : code et extra remontés", async () => {
    const m = mock(409, { error: "x", code: "payment_not_authorized", stripeStatus: "requires_action" });
    await expect(m.e.finalizeOrder("ord-12345678")).rejects.toMatchObject({ code: "payment_not_authorized", extra: { stripeStatus: "requires_action" } });
  });
});

describe("clé publiable Stripe et variante", () => {
  it("pk_live_ refusée hors variante prod (staging, variante inconnue ou absente)", () => {
    expect(stripeKeyProblems({ variant: "staging", publishableKey: "pk_live_abc123" })[0]).toMatch(/pk_live_/);
    expect(stripeKeyProblems({ variant: undefined, publishableKey: "pk_live_abc123" })).toHaveLength(1);
    expect(stripeKeyProblems({ variant: "STAGING ", publishableKey: " pk_live_abc123 " })).toHaveLength(1);
  });
  it("pk_live_ admise en prod seulement, pk_test_ admise hors prod seulement, absente tolérée", () => {
    expect(stripeKeyProblems({ variant: "prod", publishableKey: "pk_live_abc123" })).toEqual([]);
    expect(stripeKeyProblems({ variant: "prod", publishableKey: "pk_test_abc123" })[0]).toMatch(/pk_live_/);
    expect(stripeKeyProblems({ variant: "staging", publishableKey: "pk_test_abc123" })).toEqual([]);
    expect(stripeKeyProblems({ variant: "staging", publishableKey: "" })).toEqual([]);
    expect(stripeKeyProblems({ variant: "staging", publishableKey: undefined })).toEqual([]);
  });
  it("clé secrète ou valeur étrangère refusée, quelle que soit la variante", () => {
    for (const key of ["sk_test_abc", "sk_live_abc", "rk_live_abc", "whsec_abc", "pk_live_", "pk_test_a b", "n'importe quoi"]) {
      expect(stripeKeyProblems({ variant: "prod", publishableKey: key })).toHaveLength(1);
      expect(stripeKeyProblems({ variant: "staging", publishableKey: key })).toHaveLength(1);
    }
  });
});

describe("configuration Expo", () => {
  const STRIPE_VAR = "EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY";
  const KEYS = ["APP_VARIANT", "EAS_BUILD_PROFILE", "EXPO_PUBLIC_API_BASE_URL", "EXPO_PUBLIC_FIREBASE_PROJECT_ID", "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN", STRIPE_VAR];
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const build = (stripe: string | undefined) => {
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, {
      APP_VARIANT: "staging",
      EXPO_PUBLIC_FIREBASE_PROJECT_ID: "izymoto-staging-1dec9",
      EXPO_PUBLIC_API_BASE_URL: "https://izymoto-staging.vercel.app",
      EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "izymoto-staging-1dec9.firebaseapp.com",
    });
    if (stripe !== undefined) process.env[STRIPE_VAR] = stripe;
    return appConfig({ config: {} } as never);
  };
  it("plugin Stripe : Google Pay activé, aucun merchantIdentifier ; plugin de lint en tête", () => {
    const plugins = build("pk_test_abc123").plugins as unknown[];
    expect(plugins[0]).toBe("./plugins/withReleaseLintDisabled");
    expect(plugins).toContainEqual(["@stripe/stripe-react-native", { enableGooglePay: true }]);
    expect(JSON.stringify(plugins)).not.toMatch(/merchantIdentifier/);
  });
  it("staging avec pk_live_ : configuration refusée ; la clé n'apparaît jamais dans la configuration", () => {
    expect(() => build("pk_live_abc123")).toThrow(/pk_live_/);
    expect(JSON.stringify(build("pk_test_abc123"))).not.toMatch(/pk_test_abc123/);
  });
});
