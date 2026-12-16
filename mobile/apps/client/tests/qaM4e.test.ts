// QA hostile du lot M4e (attente et course) : machine d'états, sondage, annulation, fiche chauffeur, partage,
// liens entrants, notifications, reprise. Fonctions pures et clients injectés ; aucun réseau réel.
import { beforeEach, describe, expect, it, vi } from "vitest";

const handleURLCallback = vi.hoisted(() => vi.fn());
vi.mock("@stripe/stripe-react-native", () => ({ handleURLCallback }));

import { redirectSystemPath } from "../app/+native-intent";
import { createClientApi, type FetchImpl } from "../src/api/client";
import { endpoints } from "../src/api/endpoints";
import { ClientApiError } from "../src/api/errors";
import { parseClientDeepLink } from "../src/deepLinks";
import { takePendingPath } from "../src/pending";
import {
  CANCEL_IDLE,
  cancelReducer,
  classifyCancelError,
  confirmLabel,
  parseCancelQuote,
  parseCancelResult,
  type CancelEvent,
  type CancelQuote,
  type CancelState,
} from "../src/ride/cancelFlow";
import { courseHrefFromNotification } from "../src/ride/links";
import { createPoller, isFatalPollError, type Timers } from "../src/ride/poller";
import {
  RIDE_ID_RE,
  formatRating,
  isTerminal,
  mergeRide,
  parseRide,
  parseRideList,
  pickActiveRide,
  safePhone,
  showsCancel,
  showsDriver,
  type RideStatus,
  type RideSummary,
  type RideView,
} from "../src/ride/ride";
import { createShareStore, fetchPublicShare, linkHostsFor, parsePublicShare, parseShareLink, parseShares } from "../src/ride/share";

const TOKEN = "A".repeat(43);
const BASE = "https://izymoto-staging.vercel.app";
const ALL: RideStatus[] = ["searching", "accepted", "driver_en_route", "driver_arrived", "in_progress", "completed", "cancelled"];

const DRIVER = { firstName: "Karim", photoUrl: null, moto: { brand: "Honda", model: "Gold Wing", color: "Noir", plate: "AB-123-CD" }, phone: "+33612345678" };
const RAW = (over: Record<string, unknown> = {}, driver: unknown = DRIVER, tracking: unknown = null) => ({
  ride: {
    id: "card_pi_1", reservationId: "CMD-ABC123", status: "driver_en_route", depart: "10 Rue de Rivoli", arrivee: "Orly",
    departCoords: { lat: 48.85, lng: 2.36 }, arriveeCoords: { lat: 48.72, lng: 2.37 }, departureAt: "2026-12-16T10:15:00.000Z",
    totalCents: 9600, capturedCents: null, cancellation: null, ...over,
  },
  driver,
  tracking,
  shareActive: false,
});
const ride = (over: Record<string, unknown> = {}, driver: unknown = DRIVER, tracking: unknown = null): RideView => parseRide(RAW(over, driver, tracking));
const at = (status: RideStatus, id = "card_pi_1") => ride({ status, id });

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
function fakeTimers() {
  let next = 1;
  const queue = new Map<number, { fn: () => void; ms: number }>();
  const timers: Timers = { set: (fn, ms) => { const id = next++; queue.set(id, { fn, ms }); return id; }, clear: (h) => void queue.delete(h as number) };
  return {
    timers,
    pending: () => [...queue.values()].map((q) => q.ms),
    async fire() {
      const first = [...queue.entries()][0];
      if (!first) return false;
      queue.delete(first[0]);
      first[1].fn();
      await flush();
      return true;
    },
  };
}

// ------------------------------------------------------------------------------------------------ Machine d'états

describe("machine d'états : transitions dans le désordre", () => {
  it("toute séquence de 1 à 3 lectures contenant un état terminal finit terminale (aucune résurrection)", () => {
    const seqs: RideStatus[][] = [];
    for (const a of ALL) {
      seqs.push([a]);
      for (const b of ALL) {
        seqs.push([a, b]);
        for (const c of ALL) seqs.push([a, b, c]);
      }
    }
    for (const seq of seqs) {
      let view: RideView | null = null;
      for (const s of seq) view = mergeRide(view, at(s));
      const sawTerminal = seq.some((s) => isTerminal(s));
      if (sawTerminal) expect(isTerminal(view!.status), seq.join(">")).toBe(true);
    }
  });
  it("lecture tardive d'avant l'annulation / la fin : la vue terminale est gardée, y compris ses frais", () => {
    const cancelled = ride({ status: "cancelled", cancellation: { by: "client", feeCents: 1000, paymentOutcome: "captured" } }, null);
    for (const late of ["searching", "accepted", "driver_en_route", "driver_arrived", "in_progress"] as const) {
      const merged = mergeRide(cancelled, at(late));
      expect(merged, late).toBe(cancelled);
      expect(merged.cancellation?.feeCents).toBe(1000);
    }
  });
  it("autre course (identifiant différent) : la vue terminale précédente ne masque pas la nouvelle", () => {
    expect(mergeRide(at("completed", "a"), at("accepted", "b")).id).toBe("b");
  });
  it("retour en arrière non terminal accepté (le serveur fait foi : chauffeur libéré -> recherche) mais jamais d'annulation proposée en course", () => {
    const back = mergeRide(at("in_progress"), at("searching"));
    expect(back.status).toBe("searching");
    expect(showsCancel("in_progress")).toBe(false);
    expect(showsCancel("completed")).toBe(false);
    expect(showsCancel("cancelled")).toBe(false);
  });
  it("durcissement : un état terminal ne doit pas être remplacé par l'autre état terminal (cancelled -> completed)", () => {
    const merged = mergeRide(at("cancelled"), at("completed"));
    expect(merged.status).toBe("cancelled");
  });
  it("statut inconnu / mal typé / casse différente -> invalid_response (jamais d'état par défaut)", () => {
    for (const status of ["COMPLETED", "completed ", "", "refunded", "assigned", "expired", "__proto__", "constructor", "toString", null, undefined, 5, true, ["completed"], { s: 1 }]) {
      expect(() => ride({ status }), JSON.stringify(status)).toThrowError(ClientApiError);
      try {
        ride({ status });
      } catch (e) {
        expect((e as ClientApiError).code).toBe("invalid_response");
      }
    }
  });
  it("réponses malformées -> invalid_response, jamais une exception brute ni un objet à moitié rempli", () => {
    const bads: unknown[] = [null, undefined, "x", 5, [], [RAW()], {}, { ride: null }, { ride: [] }, { ride: "x" }, { ride: { id: "x" } }];
    for (const raw of bads) expect(() => parseRide(raw), JSON.stringify(raw)).toThrowError(ClientApiError);
    for (const id of ["", "a/b", "a b", "../x", "x".repeat(201), "a\n", "é", 12, null]) expect(() => ride({ id }), JSON.stringify(id)).toThrowError(ClientApiError);
    expect(RIDE_ID_RE.test("a\n")).toBe(false);
  });
  it("types incohérents des champs secondaires : valeurs ignorées ou refusées, jamais propagées", () => {
    const v = ride({ totalCents: "9600", capturedCents: 96.5, departCoords: { lat: "48", lng: 2 }, arriveeCoords: { lat: 91, lng: 2 }, departureAt: "pas une date", cancellation: null });
    expect(v.totalCents).toBeNull();
    expect(v.capturedCents).toBeNull();
    expect(v.departCoords).toBeNull();
    expect(v.arriveeCoords).toBeNull();
    expect(v.departureAt).toBeNull();
    for (const totalCents of [-1, 1_000_001, Number.POSITIVE_INFINITY, 1e21, {}, []]) expect(ride({ totalCents }).totalCents, String(totalCents)).toBeNull();
    const c = ride({ status: "cancelled", cancellation: { by: 5, feeCents: -50, paymentOutcome: {} } }, null).cancellation;
    expect(c).toEqual({ by: null, feeCents: 0, paymentOutcome: null });
    expect(() => ride({ cancellation: [] })).toThrowError(ClientApiError);
    expect(ride({ depart: "x".repeat(301) }).depart).toHaveLength(300);
    expect(shareActiveOf({ shareActive: "true" })).toBe(false);
  });
  it("liste : statut inconnu refusé, identifiants douteux écartés, jamais de doublon d'objet", () => {
    expect(() => parseRideList({ rides: [{ id: "a", status: "weird" }] })).toThrowError(ClientApiError);
    for (const raw of [null, [], {}, { rides: "x" }, { rides: [null] }, { rides: [[]] }]) expect(() => parseRideList(raw), JSON.stringify(raw)).toThrowError(ClientApiError);
    expect(parseRideList({ rides: [{ id: "../x", status: "accepted" }, { id: "ok", status: "accepted", departureAt: "x" }] })).toEqual([{ id: "ok", status: "accepted", departureAt: null }]);
  });
  it("course d'un autre compte : le 404 du serveur rend le sondage fatal (arrêt, aucune relance)", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchImpl = async (url) => {
      calls.push(url);
      return { ok: false, status: 404, json: async () => ({ code: "not_found", error: "Course introuvable." }) };
    };
    const api = endpoints(createClientApi({ baseUrl: BASE, getToken: async () => "t", fetchImpl }));
    const t = fakeTimers();
    const errors: boolean[] = [];
    const p = createPoller<RideView>({ fetch: () => api.ride("card_pi_autre"), onData: () => undefined, onError: (_e, fatal) => errors.push(fatal), isDone: () => false, timers: t.timers });
    p.start();
    await flush();
    expect(errors).toEqual([true]);
    expect(p.isRunning()).toBe(false);
    expect(t.pending()).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});
const shareActiveOf = (over: Record<string, unknown>) => parseRide({ ...RAW(), ...over }).shareActive;

// ------------------------------------------------------------------------------------------------ Sondage

describe("sondage : une requête à la fois, arrêts, erreurs", () => {
  it("jamais deux requêtes en vol, même avec start/refreshNow répétés pendant une réponse lente", async () => {
    const t = fakeTimers();
    let inflight = 0;
    let max = 0;
    const resolvers: Array<() => void> = [];
    const fetch = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          inflight++;
          max = Math.max(max, inflight);
          resolvers.push(() => {
            inflight--;
            resolve("x");
          });
        })
    );
    const p = createPoller<string>({ fetch, onData: () => undefined, onError: () => undefined, isDone: () => false, timers: t.timers });
    p.start();
    p.start();
    p.refreshNow();
    p.refreshNow();
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);
    resolvers[0]!();
    await flush();
    expect(t.pending()).toEqual([5000]);
    expect(max).toBe(1);
  });
  it("arrière-plan puis retour pendant une réponse en vol : la réponse périmée est ignorée, une seule lecture neuve", async () => {
    const t = fakeTimers();
    const resolvers: Array<(v: string) => void> = [];
    const seen: string[] = [];
    const fetch = vi.fn(() => new Promise<string>((r) => resolvers.push(r)));
    const p = createPoller<string>({ fetch, onData: (v) => seen.push(v), onError: () => undefined, isDone: () => false, timers: t.timers });
    p.start();
    p.stop();
    p.start();
    expect(fetch).toHaveBeenCalledTimes(2);
    resolvers[0]!("périmée");
    await flush();
    expect(seen).toEqual([]);
    resolvers[1]!("fraîche");
    await flush();
    expect(seen).toEqual(["fraîche"]);
    expect(t.pending()).toEqual([5000]);
  });
  it("stop() annule l'échéance planifiée ; plus aucune requête ensuite", async () => {
    const t = fakeTimers();
    const fetch = vi.fn(async () => "x");
    const p = createPoller<string>({ fetch, onData: () => undefined, onError: () => undefined, isDone: () => false, timers: t.timers });
    p.start();
    await flush();
    expect(t.pending()).toEqual([5000]);
    p.stop();
    expect(t.pending()).toEqual([]);
    p.refreshNow();
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("état terminal : arrêt immédiat ; un redémarrage (retour au premier plan) ne fait qu'UNE lecture puis s'arrête", async () => {
    const t = fakeTimers();
    const fetch = vi.fn(async () => "completed");
    const p = createPoller<string>({ fetch, onData: () => undefined, onError: () => undefined, isDone: (v) => v === "completed", timers: t.timers });
    p.start();
    await flush();
    expect(p.isRunning()).toBe(false);
    expect(t.pending()).toEqual([]);
    p.start();
    await flush();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(t.pending()).toEqual([]);
  });
  it("attente en erreur : 5xx, réseau, 429 rallongent l'attente (jusqu'à 30 s), ne s'arrêtent jamais ; invalid_response non fatale", async () => {
    const t = fakeTimers();
    const errs = [new ClientApiError(500, "server_error", "x"), new ClientApiError(429, "rate_limited", "x", {}, 30), new ClientApiError(0, "network", "x"), new ClientApiError(0, "invalid_response", "x"), new ClientApiError(0, "timeout", "x"), new ClientApiError(502, "x", "x"), new ClientApiError(503, "x", "x")];
    let n = 0;
    const p = createPoller<string>({ fetch: async () => { throw errs[n++ % errs.length]; }, onData: () => undefined, onError: () => undefined, isDone: () => false, timers: t.timers });
    p.start();
    await flush();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      waits.push(...t.pending());
      await t.fire();
    }
    expect(waits).toEqual([10_000, 20_000, 30_000, 30_000, 30_000, 30_000, 30_000]);
    expect(p.isRunning()).toBe(true);
  });
  it("un callback qui lève ne tue pas le sondage ni ne laisse la requête « en vol » à jamais", async () => {
    const t = fakeTimers();
    let boom = true;
    const fetch = vi.fn(async () => "x");
    const p = createPoller<string>({
      fetch,
      onData: () => {
        if (boom) {
          boom = false;
          throw new Error("rendu");
        }
      },
      onError: () => undefined,
      isDone: () => false,
      timers: t.timers,
    });
    p.start();
    await flush();
    expect(p.isRunning()).toBe(true);
    await t.fire();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("fetch qui lève de façon synchrone (hors promesse) : traité comme une erreur, pas d'exception non gérée", async () => {
    const t = fakeTimers();
    const errors: boolean[] = [];
    const p = createPoller<string>({ fetch: () => { throw new TypeError("boom"); }, onData: () => undefined, onError: (_e, f) => errors.push(f), isDone: () => false, timers: t.timers });
    expect(() => p.start()).not.toThrow();
    await flush();
    expect(errors).toEqual([false]);
    expect(t.pending()).toEqual([10_000]);
  });
  it("erreurs définitives : seulement 401, 403, 404 (et leurs codes) ; 400, 409, 410, 5xx et erreurs non typées sont provisoires", () => {
    for (const s of [401, 403, 404]) expect(isFatalPollError(new ClientApiError(s, "x", "x")), String(s)).toBe(true);
    expect(isFatalPollError(new ClientApiError(0, "unauthenticated", "x"))).toBe(true);
    expect(isFatalPollError(new ClientApiError(0, "not_client", "x"))).toBe(true);
    for (const s of [0, 400, 409, 410, 429, 500, 502, 503]) expect(isFatalPollError(new ClientApiError(s, "x", "x")), String(s)).toBe(false);
    for (const e of [null, undefined, "404", { status: 404 }, new Error("404")]) expect(isFatalPollError(e)).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------ Annulation

const q = (feeCents: number, over: Partial<CancelQuote> = {}): CancelQuote => ({ cancellable: true, feeCents, message: "", freeUntil: null, ...over });
const run = (events: CancelEvent[], from: CancelState = CANCEL_IDLE) => events.reduce(cancelReducer, from);

describe("annulation : machine d'états", () => {
  it("dryRun puis confirmation : on n'atteint « submitting » qu'après aperçu ET confirmation, avec les frais de l'aperçu", () => {
    expect(cancelReducer(CANCEL_IDLE, { type: "submit" })).toBe(CANCEL_IDLE);
    expect(run([{ type: "open" }, { type: "submit" }])).toEqual({ step: "loading" });
    const s = run([{ type: "open" }, { type: "quote", quote: q(1000) }, { type: "submit" }]);
    expect(s).toEqual({ step: "submitting", quote: q(1000) });
  });
  it("événements hors séquence ignorés (réponse tardive après fermeture, « done » sans envoi, échec sans requête)", () => {
    const stale: CancelEvent[] = [
      { type: "quote", quote: q(0) },
      { type: "done" },
      { type: "failure", failure: { kind: "error", message: "x" } },
      { type: "failure", failure: { kind: "fee_changed", quote: q(5) } },
    ];
    for (const e of stale) expect(cancelReducer(CANCEL_IDLE, e), e.type).toBe(CANCEL_IDLE);
    const confirm = run([{ type: "open" }, { type: "quote", quote: q(1000) }]);
    expect(cancelReducer(confirm, { type: "done" })).toBe(confirm);
    expect(cancelReducer(confirm, { type: "failure", failure: { kind: "error", message: "x" } })).toBe(confirm);
    expect(cancelReducer(confirm, { type: "open" })).toBe(confirm);
    expect(cancelReducer(confirm, { type: "quote", quote: q(0) })).toBe(confirm);
  });
  it("double appui : le second « submit » ne change rien (même objet d'état) ; pas de fermeture pendant l'envoi", () => {
    const sub = run([{ type: "open" }, { type: "quote", quote: q(1000) }, { type: "submit" }]);
    expect(cancelReducer(sub, { type: "submit" })).toBe(sub);
    expect(cancelReducer(sub, { type: "close" })).toBe(sub);
    expect(cancelReducer(sub, { type: "open" })).toBe(sub);
    expect(cancelReducer(sub, { type: "quote", quote: q(0) })).toBe(sub);
  });
  it("fee_changed : nouveau montant, reconfirmation obligatoire (on ne repart pas en « submitting » tout seul)", () => {
    const sub = run([{ type: "open" }, { type: "quote", quote: q(1000) }, { type: "submit" }]);
    const failure = classifyCancelError(new ClientApiError(409, "fee_changed", "x", { newFeeCents: 0, message: "Gratuit" }));
    const s = cancelReducer(sub, { type: "failure", failure });
    expect(s).toMatchObject({ step: "confirm", quote: { feeCents: 0 }, note: expect.stringContaining("changé") });
    expect(confirmLabel((s as { quote: CancelQuote }).quote)).toBe("Annuler la course");
    expect(cancelReducer(s, { type: "submit" })).toMatchObject({ step: "submitting", quote: { feeCents: 0 } });
  });
  it("fee_changed avec montant absent / négatif / non entier / texte : traité comme une erreur, jamais un montant inventé", () => {
    for (const newFeeCents of [undefined, -1, 10.5, "1000", null, Number.NaN, 1_000_001]) {
      const f = classifyCancelError(new ClientApiError(409, "fee_changed", "x", { newFeeCents }));
      expect(f.kind, String(newFeeCents)).toBe("error");
    }
  });
  it("not_cancellable : message court du serveur conservé, sinon repli ; texte trop long ou vide remplacé", () => {
    expect(classifyCancelError(new ClientApiError(409, "not_cancellable", "La course a démarré."))).toEqual({ kind: "not_cancellable", message: "La course a démarré." });
    for (const message of ["", "x".repeat(201)]) {
      const f = classifyCancelError(new ClientApiError(409, "not_cancellable", message));
      expect(f).toEqual({ kind: "not_cancellable", message: "Cette course ne peut plus être annulée." });
    }
  });
  it("contact_support : écran d'aide (appel Izymoto), depuis l'aperçu comme depuis l'envoi ; « open » possible ensuite", () => {
    const failure = classifyCancelError(new ClientApiError(409, "contact_support", "x"));
    expect(failure.kind).toBe("contact_support");
    const fromLoading = run([{ type: "open" }, { type: "failure", failure }]);
    expect(fromLoading.step).toBe("support");
    const fromSubmit = run([{ type: "open" }, { type: "quote", quote: q(500) }, { type: "submit" }, { type: "failure", failure }]);
    expect(fromSubmit.step).toBe("support");
    expect(cancelReducer(fromSubmit, { type: "close" })).toBe(CANCEL_IDLE);
  });
  it("502 payment_provider_failed : « retry » avec la MÊME confirmation de frais ; rappel -> envoi ; deux 502 de suite possibles ; jamais de retry hors envoi", () => {
    const f = classifyCancelError(new ClientApiError(502, "payment_provider_failed", "x"));
    expect(f.kind).toBe("payment_retry");
    const sub = run([{ type: "open" }, { type: "quote", quote: q(1000) }, { type: "submit" }]);
    const retry = cancelReducer(sub, { type: "failure", failure: f });
    expect(retry).toMatchObject({ step: "retry", quote: { feeCents: 1000 } });
    const again = run([{ type: "submit" }, { type: "failure", failure: f }], retry);
    expect(again).toMatchObject({ step: "retry", quote: { feeCents: 1000 } });
    expect(run([{ type: "submit" }, { type: "done" }], retry)).toBe(CANCEL_IDLE);
    const fromLoading = run([{ type: "open" }, { type: "failure", failure: f }]);
    expect(fromLoading.step).toBe("error");
  });
  it("502 sans code reconnu, erreurs non typées, texte du serveur : message générique en français, jamais le message brut", () => {
    for (const e of [new ClientApiError(502, "bad_gateway", "<html>boom</html>"), new TypeError("Network request failed"), "x", null, undefined]) {
      const f = classifyCancelError(e);
      expect(f.kind).toBe("error");
      expect(JSON.stringify(f)).not.toMatch(/html|boom|Network request/);
    }
  });
  it("aperçu non annulable : jamais de bouton de confirmation ; message vide remplacé", () => {
    const s = run([{ type: "open" }, { type: "quote", quote: q(0, { cancellable: false, message: "" }) }]);
    expect(s).toEqual({ step: "error", message: "Cette course ne peut plus être annulée." });
    expect(cancelReducer(s, { type: "submit" })).toBe(s);
  });
  it("aperçu hostile : frais texte / négatif / décimal / énorme / cancellable non booléen / racine non objet -> invalid_response", () => {
    for (const feeCents of ["1000", -1, 10.5, 1_000_001, null, undefined, {}, Number.NaN]) {
      expect(() => parseCancelQuote({ cancellable: true, feeCents }), String(feeCents)).toThrowError(ClientApiError);
    }
    for (const cancellable of ["true", 1, null, undefined]) expect(() => parseCancelQuote({ cancellable, feeCents: 0 })).toThrowError(ClientApiError);
    for (const raw of [null, [], "x", 5]) expect(() => parseCancelQuote(raw)).toThrowError(ClientApiError);
    expect(parseCancelQuote({ cancellable: true, feeCents: 0, message: "x".repeat(300), freeUntil: 5, extra: "ignoré" })).toEqual({ cancellable: true, feeCents: 0, message: "", freeUntil: null });
  });
  it("résultat d'annulation : seul status « cancelled » avec frais valides est accepté", () => {
    for (const raw of [{ status: "completed", feeCents: 0 }, { status: "cancelled", feeCents: -1 }, { status: "cancelled" }, { feeCents: 0 }, null, []]) {
      expect(() => parseCancelResult(raw), JSON.stringify(raw)).toThrowError(ClientApiError);
    }
  });
  it("API : annulation avec jeton -> frais affichés envoyés tels quels ; 409 fee_changed du serveur arrive avec le nouveau montant ; 502 -> retry", async () => {
    const bodies: string[] = [];
    const responses: Array<{ status: number; body: unknown }> = [
      { status: 409, body: { code: "fee_changed", error: "Frais.", newFeeCents: 0, message: "Gratuit" } },
      { status: 502, body: { code: "payment_provider_failed", error: "Stripe." } },
      { status: 409, body: { code: "not_cancellable", error: "La course a démarré.", reason: "ride_started" } },
    ];
    let i = 0;
    const fetchImpl: FetchImpl = async (_url, init) => {
      bodies.push(init.body ?? "");
      const r = responses[i++]!;
      return { ok: false, status: r.status, json: async () => r.body };
    };
    const api = endpoints(createClientApi({ baseUrl: BASE, getToken: async () => "t", fetchImpl }));
    const kinds: string[] = [];
    for (let n = 0; n < 3; n++) {
      try {
        await api.cancelRide("card_pi_1", 1000);
      } catch (e) {
        kinds.push(classifyCancelError(e).kind);
      }
    }
    expect(kinds).toEqual(["fee_changed", "payment_retry", "not_cancellable"]);
    expect(bodies).toEqual(['{"expectedFeeCents":1000}', '{"expectedFeeCents":1000}', '{"expectedFeeCents":1000}']);
  });
});

// ------------------------------------------------------------------------------------------------ Fiche chauffeur

describe("fiche chauffeur : téléphone, photo, note", () => {
  it("téléphone : aucun schéma, aucune injection ; seules les formes numériques sont conservées et normalisées", () => {
    const bad = [
      "tel:+33612345678", "javascript:alert(1)", "+33612345678;ext=1", "+33612345678,1", "+33612345678#", "*31#0612345678", "+33(0)612345678", "++33612345678",
      "+3361234567890123", "12345", "", "   ", "abc", "+33 6 12 34 56 78 ‮", "＋33612345678", "٠٦١٢٣٤٥٦٧٨", "0612345678\u0000", "+33612345678?x=1", "sms:+33612345678",
      5, null, undefined, {}, ["+33612345678"],
    ];
    for (const p of bad) expect(safePhone(p), JSON.stringify(p)).toBeNull();
    expect(safePhone("+33 6 12 34 56 78")).toBe("+33612345678");
    expect(safePhone("06.12.34.56.78")).toBe("0612345678");
    expect(safePhone("06-12-34-56-78")).toBe("0612345678");
    for (const phone of ["tel:+33612345678", "javascript:alert(1)", "+33612345678;ext=1"]) expect(ride({}, { ...DRIVER, phone }).driver?.phone, phone).toBeNull();
  });
  it("téléphone : jamais conservé tel quel dans la vue (la valeur normalisée n'a que + et chiffres)", () => {
    for (const raw of ["+33 6 12 34 56 78", "06.12.34.56.78", "+33-6-12-34-56-78"]) {
      expect(ride({}, { ...DRIVER, phone: raw }).driver?.phone).toMatch(/^\+?[0-9]{6,15}$/);
    }
  });
  it("téléphone absent : pas de bouton d'appel possible (null) ; vue sans fiche chauffeur avant l'acceptation", () => {
    const { phone: _p, ...noPhone } = DRIVER;
    expect(ride({}, noPhone).driver?.phone).toBeNull();
    expect(ride({ status: "searching" }, null).driver).toBeNull();
    expect(showsDriver(ride({ status: "searching" }, DRIVER))).toBe(false);
    expect(showsDriver(ride({ status: "cancelled" }, DRIVER))).toBe(false);
    expect(showsDriver(ride({ status: "completed" }, DRIVER))).toBe(true);
    expect(showsDriver(ride({ status: "accepted" }, null))).toBe(false);
  });
  it("défense en profondeur : un numéro reçu hors étapes « en route / arrivé / en course » (recherche, annulée, terminée) doit être écarté par l'appli", () => {
    for (const status of ["searching", "cancelled", "completed"] as const) expect(ride({ status }, DRIVER).driver?.phone ?? null, status).toBeNull();
  });
  it("photo : https uniquement ; http, javascript, data, file, espaces, vide, trop longue et types douteux -> initiales", () => {
    const urls = ["http://x.test/a.jpg", "javascript:alert(1)", "data:image/png;base64,AAAA", "file:///etc/passwd", "HTTPS://x.test/a.jpg", "https://", "https://x.test/a b.jpg", " https://x.test/a.jpg", "", "https://x.test/" + "a".repeat(500), 5, null, {}, ["https://x.test/a.jpg"]];
    for (const photoUrl of urls) expect(ride({}, { ...DRIVER, photoUrl }).driver?.photoUrl, JSON.stringify(photoUrl)).toBeNull();
    expect(ride({}, { ...DRIVER, photoUrl: "https://cdn.test/a.jpg" }).driver?.photoUrl).toBe("https://cdn.test/a.jpg");
  });
  it("note : absente sous 10 notes, bornes strictes 1 à 5, entiers seulement ; jamais bloquante ; affichage « 4,8 · 10+ »", () => {
    const rate = (rating: unknown) => ride({}, { ...DRIVER, rating }).driver?.rating ?? null;
    expect(rate({ average: 4.8, count: 10 })).toEqual({ average: 4.8, count: 10 });
    for (const r of [{ average: 4.8, count: 9 }, { average: 4.8, count: 0 }, { average: 4.8, count: -10 }, { average: 4.8, count: 10.5 }, { average: 0.9, count: 20 }, { average: 5.1, count: 20 }, { average: 0, count: 20 }, { average: "4.8", count: 20 }, { average: 4.8, count: "20" }, { average: Number.POSITIVE_INFINITY, count: 20 }, { average: 4.8, count: 1_000_001 }, null, "n", [], 5]) {
      expect(rate(r), JSON.stringify(r)).toBeNull();
    }
    expect(formatRating({ average: 4.8, count: 10 })).toBe("4,8 · 10+");
    expect(formatRating({ average: 4.8, count: 9 })).toBeNull();
    expect(formatRating({ average: 5, count: 27 })).toBe("5,0 · 20+");
    expect(formatRating(null)).toBeNull();
  });
  it("prénom : tronqué à l'affichage par le serveur ; trop long (> 60) refusé ; vide accepté (« Votre chauffeur »)", () => {
    expect(() => ride({}, { ...DRIVER, firstName: "x".repeat(61) })).toThrowError(ClientApiError);
    expect(ride({}, { ...DRIVER, firstName: "   " }).driver?.firstName).toBe("");
    expect(() => ride({}, "chauffeur")).toThrowError(ClientApiError);
    expect(() => ride({}, [])).toThrowError(ClientApiError);
  });
  it("aucun champ non prévu n'est conservé (nom de famille, identifiant du chauffeur, documents)", () => {
    const v = ride({}, { ...DRIVER, lastName: "Bensalah", uid: "drv1", iban: "FR76", status: "active", moto: { ...DRIVER.moto, year: 2022, vin: "X" } });
    expect(JSON.stringify(v)).not.toMatch(/Bensalah|drv1|FR76|vin/);
  });
});

// ------------------------------------------------------------------------------------------------ Position

describe("position : seulement celle fournie pour cette course, valeurs bornées", () => {
  const track = (position: unknown, extra: Record<string, unknown> = {}) => ride({}, DRIVER, { position, eta: null, route: null, ...extra }).tracking?.position ?? null;
  it("coordonnées hors bornes, texte, NaN, absentes ou tableau : aucune position (jamais 0,0 ni valeur inventée)", () => {
    for (const p of [{ lat: 91, lng: 2 }, { lat: 48, lng: 181 }, { lat: "48", lng: "2" }, { lat: 48 }, { lng: 2 }, {}, { lat: null, lng: null }, { lat: Infinity, lng: 2 }]) {
      expect(track(p), JSON.stringify(p)).toBeNull();
    }
    // Forme non objet : réponse refusée en bloc (invalid_response), jamais une position approximative.
    for (const p of [[], "x", 5]) expect(() => track(p), JSON.stringify(p)).toThrowError(ClientApiError);
    expect(track({ lat: 48.85, lng: 2.35, heading: "nord", stale: "yes" })).toEqual({ lat: 48.85, lng: 2.35, heading: null, stale: false });
  });
  it("position périmée : indicateur conservé ; heure d'arrivée sans date valide ignorée ; itinéraire démesuré ignoré", () => {
    expect(track({ lat: 48.85, lng: 2.35, stale: true })?.stale).toBe(true);
    const t = ride({}, DRIVER, { position: null, eta: { arrivalAt: "demain", approximate: true, phase: "pickup" }, route: { polyline: "a".repeat(200_001) } }).tracking;
    expect(t).toEqual({ position: null, eta: null, polyline: null });
  });
  it("durcissement : une position reçue pour une course terminée, annulée ou en recherche ne doit pas être gardée (la carte l'afficherait)", () => {
    for (const status of ["completed", "cancelled", "searching"] as const) {
      expect(ride({ status }, DRIVER, { position: { lat: 48.85, lng: 2.35 }, eta: null, route: null }).tracking?.position ?? null, status).toBeNull();
    }
  });
});

// ------------------------------------------------------------------------------------------------ Partage

describe("partage : lien du serveur, mémoire locale, vue publique", () => {
  it("lien : http, autre schéma, port, identifiants, requête, fragment, chemin à 3 segments, jeton incohérent, espaces -> refusés", () => {
    const bad = [
      `http://izymoto.com/t/${TOKEN}`, `HTTPS://izymoto.com/t/${TOKEN}`, `https://izymoto.com/t/${TOKEN}/vue`, `https://izymoto.com/t/${TOKEN}/`, `https://izymoto.com/${TOKEN}`,
      `https://izymoto.com/t/${TOKEN}?a=1`, `https://izymoto.com/t/${TOKEN}#a`, `https://izymoto.com@evil.test/t/${TOKEN}`, `https://izymoto.com:99999999/t/${TOKEN}`,
      ` https://izymoto.com/t/${TOKEN}`, `https://izymoto.com/t/${TOKEN} `, `https://izymoto.com\\@evil.test/t/${TOKEN}`, `ftp://izymoto.com/t/${TOKEN}`, `//izymoto.com/t/${TOKEN}`,
      `https://izymoto.com/t/${TOKEN}\n`, `https://exemple.fr/t/${"é".repeat(43)}`,
    ];
    for (const url of bad) expect(() => parseShareLink({ url, token: TOKEN }), url).toThrowError(ClientApiError);
    for (const token of ["", TOKEN.slice(1), TOKEN + "A", "é".repeat(43), `${TOKEN.slice(0, 42)}/`, null, 5]) {
      expect(() => parseShareLink({ url: `https://izymoto.com/t/${TOKEN}`, token }), String(token)).toThrowError(ClientApiError);
    }
    for (const raw of [null, undefined, [], "x", {}]) expect(() => parseShareLink(raw)).toThrowError(ClientApiError);
  });
  it("un lien de partage vers un AUTRE hôte que le serveur configuré devrait être refusé (seul le chemin et le schéma sont contrôlés)", () => {
    expect(() => parseShareLink({ url: `https://evil.test/t/${TOKEN}`, token: TOKEN }, ["izymoto.com"])).toThrow();
    expect(parseShareLink({ url: `https://izymoto.com/t/${TOKEN}`, token: TOKEN }, ["izymoto.com"]).token).toBe(TOKEN);
  });
  it("mémoire locale : jeton d'un autre compte jamais résolu ; contenu corrompu / énorme / __proto__ ignoré", async () => {
    const data = new Map<string, string>();
    const store = { getItem: async (k: string) => data.get(k) ?? null, setItem: async (k: string, v: string) => void data.set(k, v), removeItem: async (k: string) => void data.delete(k) };
    await createShareStore(store, "alice").remember(TOKEN, "card_pi_alice");
    expect(await createShareStore(store, "alice").rideFor(TOKEN)).toBe("card_pi_alice");
    expect(await createShareStore(store, "bob").rideFor(TOKEN)).toBeNull();
    expect(await createShareStore(store, "alice").rideFor("court")).toBeNull();
    for (const raw of ["{", "[]", "null", '"x"', "5", "x".repeat(4001), `{"__proto__":"x","${TOKEN}":"../etc"}`, `{"${TOKEN}":5}`, `{"${TOKEN}":"a b"}`]) {
      expect(parseShares(raw), raw.slice(0, 40)).toEqual({});
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    const throwing = { getItem: async () => { throw new Error("disque"); }, setItem: async () => undefined, removeItem: async () => undefined };
    expect(await createShareStore(throwing, "alice").rideFor(TOKEN)).toBeNull();
  });
  it("vue publique : n'expose que les champs affichables ; données personnelles reçues par erreur ignorées", () => {
    const view = parsePublicShare({
      view: { status: "in_progress", stepLabel: "En course", driverFirstName: "Karim", moto: { brand: "Honda", model: "Gold Wing", color: "Noir", plate: "AB-123-CD", vin: "X" }, etaAt: "2026-12-16T10:05:00.000Z", etaApproximate: true, name: "Marie", phone: "+33600001111", depart: "3 Impasse Cachée", lat: 48.8 },
    });
    expect(Object.keys(view).sort()).toEqual(["driverFirstName", "etaApproximate", "etaAt", "moto", "plate", "stepLabel"]);
    expect(JSON.stringify(view)).not.toMatch(/Marie|0600001111|Impasse|48\.8|vin/);
  });
  it("vue publique malformée : sans étape, étape trop longue, racine non objet -> invalid_response ; date d'arrivée invalide ignorée", () => {
    for (const raw of [null, [], "x", {}, { view: null }, { view: [] }, { view: { stepLabel: "" } }, { view: { stepLabel: "x".repeat(101) } }, { view: { stepLabel: 5 } }]) {
      expect(() => parsePublicShare(raw), JSON.stringify(raw)).toThrowError(ClientApiError);
    }
    expect(parsePublicShare({ view: { stepLabel: "ok", etaAt: "hier", moto: "x" } })).toMatchObject({ etaAt: null, moto: null, plate: null });
  });
  it("lecture publique : jeton malformé -> 404 sans appel réseau ; 404, 410, 500, corps non JSON, réseau coupé, délai dépassé -> erreurs typées", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    for (const t of ["", "../x", "a".repeat(44), `${TOKEN.slice(0, 42)}?`]) await expect(fetchPublicShare(BASE, t, fetchSpy as unknown as typeof fetch)).rejects.toMatchObject({ status: 404 });
    expect(fetchSpy).not.toHaveBeenCalled();
    const respond = (r: () => Response | Promise<Response>) => fetchPublicShare(BASE, TOKEN, (async () => r()) as unknown as typeof fetch);
    await expect(respond(() => new Response("{}", { status: 404 }))).rejects.toMatchObject({ status: 404, code: "unavailable" });
    await expect(respond(() => new Response("{}", { status: 410 }))).rejects.toMatchObject({ status: 410, code: "server_error" });
    await expect(respond(() => new Response("<html>", { status: 500 }))).rejects.toMatchObject({ status: 500, code: "server_error" });
    await expect(respond(() => new Response("pas du json", { status: 200 }))).rejects.toMatchObject({ code: "invalid_response" });
    await expect(respond(() => { throw new TypeError("Network request failed"); })).rejects.toMatchObject({ code: "network" });
    const never = (async (_u: string, init: RequestInit) => new Promise<Response>((_r, rej) => init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;
    await expect(fetchPublicShare(BASE, TOKEN, never, 10)).rejects.toMatchObject({ code: "network" });
  });
  it("sondage public : 404 -> arrêt (lien mort) ; 500 -> continue, attente rallongée ; aucune requête après arrêt", async () => {
    const t = fakeTimers();
    let status = 500;
    const fetch = (async () => new Response(JSON.stringify({ view: { stepLabel: "En course" } }), { status })) as unknown as typeof globalThis.fetch;
    const errors: boolean[] = [];
    const p = createPoller({ fetch: () => fetchPublicShare(BASE, TOKEN, fetch), onData: () => undefined, onError: (_e, f) => errors.push(f), isDone: () => false, intervalMs: 15_000, timers: t.timers });
    p.start();
    await flush();
    expect(errors).toEqual([false]);
    expect(t.pending()).toEqual([30_000]);
    status = 404;
    await t.fire();
    expect(errors).toEqual([false, true]);
    expect(p.isRunning()).toBe(false);
    expect(t.pending()).toEqual([]);
  });
  it("hôtes des liens : base http, avec chemin, avec identifiants ou invalide -> aucun hôte (aucun lien https accepté)", () => {
    for (const base of ["http://izymoto.com", "https://user:pw@izymoto.com", "https://izymoto.com/api", "izymoto.com", "", "https://", "https://izymoto.com?x=1"]) {
      expect(linkHostsFor(base), base).toEqual([]);
    }
    expect(linkHostsFor("https://izymoto.com:8443")).toEqual(["izymoto.com:8443"]);
  });
});

// ------------------------------------------------------------------------------------------------ Liens entrants

describe("liens entrants : liste blanche, aucune action déclenchée", () => {
  const hosts = ["izymoto.com"];
  const host = (url: string) => parseClientDeepLink(url, { hosts });
  it("hôtes voisins, sous-domaines, suffixes, ponctuation, IDN et IP -> accueil", () => {
    for (const h of ["izymoto.com.", "www.izymoto.com", "izymoto.com.evil.test", "evil-izymoto.com", "xizymoto.com", "izymoto.co", "izymoto.com%2eevil.test", "izymoto.com%00.evil.test", "izymoto。com", "izymoto.com\\.evil.test", "127.0.0.1", "[::1]", "izymoto.com:", "izymoto.com:443", "izymoto.com:0"]) {
      expect(host(`https://${h}/t/${TOKEN}`), h).toBe("/");
    }
  });
  it("http, schémas exotiques, relatifs au protocole, espaces, retours ligne, caractères de contrôle -> accueil", () => {
    for (const url of [
      `http://izymoto.com/t/${TOKEN}`, `HTTP://izymoto.com/t/${TOKEN}`, `ftp://izymoto.com/t/${TOKEN}`, `javascript://izymoto.com/t/${TOKEN}`, `data:text/html,https://izymoto.com/t/${TOKEN}`,
      `//izymoto.com/t/${TOKEN}`, `https:/izymoto.com/t/${TOKEN}`, `https:izymoto.com/t/${TOKEN}`, `https://izymoto.com/t/${TOKEN}\u0000`, `https://izymoto.com /t/${TOKEN}`,
      `https://izymoto.com\t/t/${TOKEN}`, `https://izymoto.com\\t\\${TOKEN}`, `file:///t/${TOKEN}`, `intent://izymoto.com/t/${TOKEN}#Intent;scheme=https;end`,
    ]) {
      expect(host(url), url).toBe("/");
    }
    // Espaces et saut de ligne autour du lien : retirés (trim), même écran, jamais un autre.
    expect(host(`  https://izymoto.com/t/${TOKEN}\n`)).toBe(`/suivi/${TOKEN}`);
  });
  it("identifiants et @ : jamais pris pour l'hôte de confiance", () => {
    for (const url of [`https://izymoto.com@evil.test/t/${TOKEN}`, `https://evil.test@izymoto.com/t/${TOKEN}`, `https://izymoto.com:pw@izymoto.com/t/${TOKEN}`, `https://@izymoto.com/t/${TOKEN}`, `https://evil.test/@izymoto.com/t/${TOKEN}`, `https://evil.test/?u=https://izymoto.com/t/${TOKEN}`, `https://evil.test/#https://izymoto.com/t/${TOKEN}`]) {
      expect(host(url), url).toBe("/");
    }
  });
  it("chemins à 3 segments ou plus, /t/{jeton}/vue, doubles barres, points, encodages -> accueil (sauf barres redondantes qui désignent le même écran)", () => {
    for (const path of [`/t/${TOKEN}/vue`, `/t/${TOKEN}/x/y`, `/t/x/vue`, `/t/${TOKEN}/..`, `/t/${TOKEN}/.`, `/../t/${TOKEN}`, `/t/./${TOKEN}`, `/t/%41${"A".repeat(42)}`, `/t/${TOKEN}%2f`, `/t%2f${TOKEN}`, `/%74/${TOKEN}`, `/T/${TOKEN}`, `/t/${TOKEN.toLowerCase().slice(0, 42)}`, `/tt/${TOKEN}`, `/t`, `/t/`, `/t/${TOKEN}%00`, `/t/${TOKEN};x`, `/t/${TOKEN}:80`]) {
      expect(host(`https://izymoto.com${path}`), path).toBe("/");
    }
    expect(host(`https://izymoto.com//t//${TOKEN}`)).toBe(`/suivi/${TOKEN}`);
  });
  it("jeton : exactement 43 caractères [A-Za-z0-9_-], sensible à la casse ; 42 / 44 / Unicode / '+' '/' '=' refusés", () => {
    for (const token of ["A".repeat(42), "A".repeat(44), "é".repeat(43), "+".repeat(43), "=".repeat(43), "A".repeat(42) + "/", "A".repeat(42) + "."]) {
      expect(host(`https://izymoto.com/t/${token}`), token).toBe("/");
    }
    expect(host(`https://izymoto.com/t/${"aB_-9".repeat(8)}abc`)).toBe(`/suivi/${"aB_-9".repeat(8)}abc`);
  });
  it("le lien ne désigne jamais /course ni une action : course, suivi direct, annulation, partage, paiement, requête ou fragment -> accueil", () => {
    for (const url of ["izymoto-client://course?id=card_pi_1", "izymoto-client://course/card_pi_1", "izymoto-client://annuler?id=x", "izymoto-client://paiement", "izymoto-client://proposition", "izymoto-client://suivi/" + TOKEN, "izymoto-client://cancel", "/course?id=card_pi_1", "/course", "/suivi/" + TOKEN, "/paiement", "https://izymoto.com/course?id=card_pi_1"]) {
      expect(host(url), url).toBe("/");
    }
  });
  it("jeton jamais lu dans la requête ni le fragment ; entrées hostiles de type / taille -> accueil sans exception", () => {
    expect(host(`https://izymoto.com/aide?t=${TOKEN}`)).toBe("/");
    expect(host(`https://izymoto.com/?/t/${TOKEN}`)).toBe("/");
    expect(host(`https://izymoto.com/#/t/${TOKEN}`)).toBe("/");
    for (const v of [null, undefined, 5, {}, [], true, "", " ", "a".repeat(2049), `https://izymoto.com/t/${TOKEN}` + "?".repeat(2100)]) expect(host(v as string), String(v).slice(0, 20)).toBe("/");
    expect(parseClientDeepLink(`https://izymoto.com/t/${TOKEN}`, { hosts: ["IZYMOTO.COM"] })).toBe("/");
  });
  it("schémas de l'appli : le jeton fonctionne sur les deux schémas (production, staging) mais pas sur un schéma voisin", () => {
    expect(parseClientDeepLink(`izymoto-client://t/${TOKEN}`)).toBe(`/suivi/${TOKEN}`);
    expect(parseClientDeepLink(`IZYMOTO-CLIENT-STAGING://t/${TOKEN}`)).toBe(`/suivi/${TOKEN}`);
    for (const scheme of ["izymoto-chauffeur", "izymoto", "izymoto-client2", "izymoto-client.evil", "izymoto-client-prod"]) expect(parseClientDeepLink(`${scheme}://t/${TOKEN}`), scheme).toBe("/");
  });
});

describe("liens entrants : point d'entrée natif (+native-intent)", () => {
  beforeEach(() => {
    handleURLCallback.mockReset();
    handleURLCallback.mockResolvedValue(true);
    takePendingPath(0);
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "https://izymoto.com");
  });
  it("stripe-redirect conservé : remis au SDK, aucune navigation, aucun chemin en attente ; le lien /t/ ne prend jamais ce chemin", () => {
    expect(redirectSystemPath({ path: "izymoto-client://stripe-redirect?payment_intent=pi_1", initial: true })).toBeNull();
    expect(handleURLCallback).toHaveBeenCalledTimes(1);
    expect(takePendingPath()).toBeNull();
    handleURLCallback.mockClear();
    expect(redirectSystemPath({ path: `https://izymoto.com/t/${TOKEN}`, initial: false })).toBe(`/suivi/${TOKEN}`);
    expect(redirectSystemPath({ path: "https://izymoto.com/stripe-redirect", initial: false })).toBe("/");
    expect(handleURLCallback).not.toHaveBeenCalled();
  });
  it("lien de partage : écran de suivi et chemin mémorisé pour l'ouverture à froid, une seule fois ; aucun appel réseau ni Stripe", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(redirectSystemPath({ path: `https://izymoto.com/t/${TOKEN}`, initial: true })).toBe(`/suivi/${TOKEN}`);
    expect(takePendingPath()).toBe(`/suivi/${TOKEN}`);
    expect(takePendingPath()).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(handleURLCallback).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
  it("un lien refusé reçu avant la session ne doit pas effacer le lien de suivi légitime déjà mémorisé", () => {
    redirectSystemPath({ path: `https://izymoto.com/t/${TOKEN}`, initial: true });
    expect(redirectSystemPath({ path: `https://evil.test/t/${TOKEN}`, initial: false })).toBe("/");
    expect(takePendingPath()).toBe(`/suivi/${TOKEN}`);
  });
  it("sans base https configurée : aucun lien universel (accueil)", () => {
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "");
    expect(redirectSystemPath({ path: `https://izymoto.com/t/${TOKEN}`, initial: false })).toBe("/");
    vi.stubEnv("EXPO_PUBLIC_API_BASE_URL", "http://localhost:3000");
    expect(redirectSystemPath({ path: `https://localhost/t/${TOKEN}`, initial: false })).toBe("/");
  });
  it("chemin mémorisé périmé (> 60 s) jamais ouvert", () => {
    vi.useFakeTimers();
    redirectSystemPath({ path: `https://izymoto.com/t/${TOKEN}`, initial: true });
    vi.advanceTimersByTime(61_000);
    expect(takePendingPath()).toBeNull();
    vi.useRealTimers();
  });
});

// ------------------------------------------------------------------------------------------------ Notifications et reprise

describe("notification : type inconnu, identifiant forgé", () => {
  const href = (type: unknown, bookingId: unknown) => courseHrefFromNotification({ type, bookingId });
  it("types non clients (chauffeur, vérification, inconnus, prototype) -> aucune route", () => {
    for (const type of ["ride_available", "push_verify", "ride_unknown", "RIDE_ACCEPTED", "ride_accepted ", "", "__proto__", "constructor", "toString", "hasOwnProperty", null, undefined, 5, ["ride_accepted"], {}]) {
      expect(href(type, "card_pi_1"), JSON.stringify(type)).toBeNull();
    }
  });
  it("identifiants forgés (traversée, requête, schéma, injection, espaces, Unicode, saut de ligne, trop long, non texte) -> aucune route", () => {
    for (const id of ["../x", "a/b", "a?x=1", "a#b", "a&b=1", "https://evil.test", "javascript:1", "a b", "é", "a\n", "a\u0000", "%2e%2e", "a%2fb", "x".repeat(201), "", " ", 0, 12, null, undefined, true, {}, [], ["a"]]) {
      expect(href("ride_accepted", id), JSON.stringify(id)).toBeNull();
    }
    expect(href("payment_action_required", "card_pi_1")).toBe("/course?id=card_pi_1");
    expect(href("ride_accepted", "x".repeat(200))).toBe(`/course?id=${"x".repeat(200)}`);
  });
  it("la route produite n'est jamais autre chose que « /course?id=<identifiant sain> » (aucune action, aucun montant, aucun jeton)", () => {
    const extra = { type: "ride_cancelled", bookingId: "card_pi_1", url: "https://evil.test", action: "cancel", amount: 5, token: TOKEN, path: "/paiement" };
    expect(courseHrefFromNotification(extra)).toBe("/course?id=card_pi_1");
  });
  it("identifiant d'une course d'un autre compte : la route est la même (le serveur répond 404 -> écran « introuvable », sondage fatal)", async () => {
    expect(href("ride_accepted", "card_pi_de_quelquun_d_autre")).toBe("/course?id=card_pi_de_quelquun_d_autre");
    const fetchImpl: FetchImpl = async () => ({ ok: false, status: 404, json: async () => ({ code: "not_found" }) });
    const api = endpoints(createClientApi({ baseUrl: BASE, getToken: async () => "t", fetchImpl }));
    const err = await api.ride("card_pi_de_quelquun_d_autre").catch((e) => e);
    expect(isFatalPollError(err)).toBe(true);
  });
});

describe("reprise au lancement", () => {
  const NOW = Date.parse("2026-12-16T10:00:00.000Z");
  const s = (id: string, status: RideStatus, departureAt: string | null = null): RideSummary => ({ id, status, departureAt });
  const iso = (ms: number) => new Date(NOW + ms).toISOString();
  it("plusieurs courses : la plus avancée d'abord, puis la plus proche ; terminées et annulées jamais", () => {
    const rides = [s("a", "searching", iso(0)), s("b", "accepted", iso(10 * 60_000)), s("c", "driver_arrived", iso(-5 * 60_000)), s("d", "in_progress"), s("e", "completed"), s("f", "cancelled")];
    expect(pickActiveRide(rides, NOW)?.id).toBe("d");
    expect(pickActiveRide(rides.filter((r) => r.id !== "d"), NOW)?.id).toBe("c");
    expect(pickActiveRide(rides.filter((r) => !["c", "d"].includes(r.id)), NOW)?.id).toBe("b");
    expect(pickActiveRide([s("x", "driver_en_route"), s("y", "driver_en_route")], NOW)?.id).toBe("x");
  });
  it("course programmée à plus d'une heure (acceptée ou en recherche) : aucune reprise ; frontière 60 min incluse", () => {
    expect(pickActiveRide([s("a", "accepted", iso(60 * 60_000 + 1))], NOW)).toBeNull();
    expect(pickActiveRide([s("a", "searching", iso(3 * 3600_000))], NOW)).toBeNull();
    expect(pickActiveRide([s("a", "accepted", iso(60 * 60_000))], NOW)?.id).toBe("a");
    expect(pickActiveRide([s("a", "driver_en_route", iso(5 * 3600_000))], NOW)?.id).toBe("a");
  });
  it("dates invalides, absentes ou passées ; liste vide : jamais d'exception", () => {
    expect(pickActiveRide([], NOW)).toBeNull();
    expect(pickActiveRide([s("a", "accepted", "n'importe quoi")], NOW)?.id).toBe("a");
    expect(pickActiveRide([s("a", "accepted", iso(-3 * 3600_000))], NOW)?.id).toBe("a");
    expect(pickActiveRide([s("a", "accepted", iso(10_000)), s("b", "accepted", "x")], NOW)).not.toBeNull();
  });
  it("tout identifiant rendu par la liste est sain (ré-utilisable dans /course?id=) : les identifiants douteux sont écartés avant le choix", () => {
    const list = parseRideList({ rides: [{ id: "../paiement", status: "in_progress" }, { id: "ok_1", status: "accepted" }] });
    expect(pickActiveRide(list, NOW)?.id).toBe("ok_1");
  });
  it("source : la reprise ne s'exécute qu'une fois par compte, ignore un écran /course déjà ouvert et ne lit que la liste (lecture seule)", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const src = readFileSync(resolve(__dirname, "../app/_layout.tsx"), "utf8");
    const block = src.slice(src.indexOf("Reprise de la course (M4e)"), src.indexOf("Téléphone non vérifié"));
    expect(block).toContain('pathRef.current !== "/course"');
    expect(block).toContain("rideResumedFor.current === user.uid");
    expect(block).toMatch(/clientApi\s*\.upcomingRides\(\)/);
    expect(block).not.toMatch(/cancelRide|shareRide|finalizeOrder|\.post\(|method: "POST"/);
    expect(block).toContain("pickActiveRide(rides, Date.now())");
    const notif = src.slice(src.indexOf("Toucher d'une notification de course (M4e)"), src.indexOf("return null;\n}\n\nfunction RootStack"));
    expect(notif).toContain("Notifications.DEFAULT_ACTION_IDENTIFIER");
    expect(notif).toContain("courseHrefFromNotification(data)");
    expect(notif).not.toMatch(/cancelRide|shareRide|finalizeOrder/);
  });
});
