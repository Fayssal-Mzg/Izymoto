// Lot M4e : course (machine d'états, lecteurs stricts, sondage, annulation, partage, liens, reprise).
import { describe, expect, it, vi } from "vitest";
import { createClientApi, type FetchImpl } from "../src/api/client";
import { endpoints } from "../src/api/endpoints";
import { ClientApiError } from "../src/api/errors";
import { parseClientDeepLink } from "../src/deepLinks";
import { shouldDisplayNotification } from "../src/notificationFilter";
import {
  CANCEL_IDLE,
  cancelReducer,
  classifyCancelError,
  confirmLabel,
  confirmText,
  parseCancelQuote,
  parseCancelResult,
  type CancelState,
} from "../src/ride/cancelFlow";
import { courseHref, courseHrefFromNotification } from "../src/ride/links";
import { createPoller, isFatalPollError, nextDelay, type Timers } from "../src/ride/poller";
import {
  cancelledMessage,
  etaText,
  finalAmountLabel,
  fitPoints,
  formatRating,
  initialsOf,
  isTerminal,
  mergeRide,
  parseRide,
  parseRideList,
  phaseOf,
  phaseSubtitle,
  phaseTitle,
  pickActiveRide,
  safePhone,
  showsCancel,
  showsDriver,
  type RideView,
} from "../src/ride/ride";
import {
  addShare,
  createShareStore,
  fetchPublicShare,
  linkHostsFor,
  parsePublicShare,
  parseShareLink,
  parseShares,
  shareMessage,
} from "../src/ride/share";

const TOKEN = "A".repeat(43);
const TOKEN2 = "b-_".repeat(14) + "bc";
const BASE = "https://izymoto-staging.vercel.app";

const RAW = (over: Record<string, unknown> = {}, driver: unknown = null, tracking: unknown = null) => ({
  ride: {
    id: "card_pi_1", reservationId: "CMD-ABC123", status: "driver_en_route", depart: "10 Rue de Rivoli", arrivee: "Orly",
    departCoords: { lat: 48.85, lng: 2.36 }, arriveeCoords: { lat: 48.72, lng: 2.37 }, departureAt: "2026-12-16T10:15:00.000Z",
    totalCents: 9600, capturedCents: null, cancellation: null, ...over,
  },
  driver,
  tracking,
  shareActive: false,
});
const DRIVER = { firstName: "Karim", photoUrl: null, moto: { brand: "Honda", model: "Gold Wing", color: "Noir", plate: "AB-123-CD" }, phone: "+33612345678" };
const ride = (over: Record<string, unknown> = {}, driver: unknown = DRIVER, tracking: unknown = null): RideView => parseRide(RAW(over, driver, tracking));

describe("lecteur de course (strict)", () => {
  it("course complète : statut, fiche chauffeur, position, ETA, itinéraire", () => {
    const v = ride({}, { ...DRIVER, rating: { average: 4.8, count: 10 } }, {
      position: { lat: 48.85, lng: 2.35, heading: 90, speed: 8, accuracy: 10, updatedAt: "2026-12-16T10:00:00.000Z", stale: false },
      eta: { arrivalAt: "2026-12-16T10:05:00.000Z", remainingMeters: 3200, approximate: false, phase: "pickup" },
      route: { phase: "pickup", polyline: "abc", distanceMeters: 1, durationSeconds: 1, computedAt: 1 },
    });
    expect(v.status).toBe("driver_en_route");
    expect(v.driver).toMatchObject({ firstName: "Karim", phone: "+33612345678", rating: { average: 4.8, count: 10 } });
    expect(v.tracking?.position).toEqual({ lat: 48.85, lng: 2.35, heading: 90, stale: false });
    expect(v.tracking?.eta).toEqual({ arrivalAt: "2026-12-16T10:05:00.000Z", approximate: false, phase: "pickup" });
    expect(v.tracking?.polyline).toBe("abc");
  });
  it("statut inconnu, identifiant douteux, réponse non objet -> invalid_response", () => {
    for (const raw of [null, "x", [], {}, { ride: null }, RAW({ status: "paid" }), RAW({ id: "../x" }), RAW({ id: "" }), RAW({ status: undefined })]) {
      expect(() => parseRide(raw), JSON.stringify(raw)).toThrowError(expect.objectContaining({ code: "invalid_response" }));
    }
  });
  it("téléphone : forme stricte (jamais un tel: douteux)", () => {
    expect(safePhone("+33 6 12 34 56 78")).toBe("+33612345678");
    for (const bad of ["tel:+33", "+33612345678;x", "06 12 34 56 78 ' OR 1", "", "123", 612345678, null, "+".repeat(10), "javascript:1"]) expect(safePhone(bad), String(bad)).toBeNull();
    expect(ride({}, { ...DRIVER, phone: "pas un numéro" }).driver?.phone).toBeNull();
    expect(ride({}, { firstName: "K", moto: {} }).driver?.phone).toBeNull();
  });
  it("note du chauffeur : rien sous 10 notes, valeurs hors bornes ignorées", () => {
    for (const rating of [{ average: 4.8, count: 0 }, { average: 4.8, count: 9 }, { average: 6, count: 20 }, { average: 0, count: 20 }, { average: "4", count: 20 }, "x"]) {
      expect(ride({}, { ...DRIVER, rating }).driver?.rating, JSON.stringify(rating)).toBeNull();
    }
    expect(formatRating({ average: 4.8, count: 10 })).toBe("4,8 · 10+");
    expect(formatRating({ average: 5, count: 27 })).toBe("5,0 · 20+");
    expect(formatRating(null)).toBeNull();
    expect(formatRating({ average: 4.8, count: 5 })).toBeNull();
  });
  it("photo : https seulement ; initiales sinon", () => {
    expect(ride({}, { ...DRIVER, photoUrl: "http://x/p.jpg" }).driver?.photoUrl).toBeNull();
    expect(ride({}, { ...DRIVER, photoUrl: "javascript:alert(1)" }).driver?.photoUrl).toBeNull();
    expect(ride({}, { ...DRIVER, photoUrl: "https://cdn.example/p.jpg" }).driver?.photoUrl).toBe("https://cdn.example/p.jpg");
    expect(initialsOf("karim")).toBe("K");
    expect(initialsOf("  ")).toBe("?");
  });
  it("coordonnées hors bornes / non numériques ignorées ; ETA sans date valide ignorée", () => {
    const v = ride({ departCoords: { lat: 99, lng: 2 }, arriveeCoords: { lat: "1", lng: 2 } }, DRIVER, { position: { lat: 200, lng: 0 }, eta: { arrivalAt: "pas une date" }, route: { polyline: "" } });
    expect(v.departCoords).toBeNull();
    expect(v.arriveeCoords).toBeNull();
    expect(v.tracking).toEqual({ position: null, eta: null, polyline: null });
  });
  it("montants : entiers de centimes bornés", () => {
    expect(ride({ totalCents: 9600.5 }).totalCents).toBeNull();
    expect(ride({ totalCents: -1 }).totalCents).toBeNull();
    expect(ride({ totalCents: 5e9 }).totalCents).toBeNull();
    expect(finalAmountLabel({ capturedCents: 9000, totalCents: 9600 })).toBe("90,00 €");
    expect(finalAmountLabel({ capturedCents: null, totalCents: 9600 })).toBe("96,00 €");
    expect(finalAmountLabel({ capturedCents: null, totalCents: null })).toBeNull();
  });
  it("liste : identifiants douteux écartés, statut inconnu refusé", () => {
    expect(parseRideList({ rides: [{ id: "a1", status: "searching", departureAt: "2026-12-16T10:15:00.000Z" }, { id: "../x", status: "searching" }] })).toEqual([
      { id: "a1", status: "searching", departureAt: "2026-12-16T10:15:00.000Z" },
    ]);
    expect(() => parseRideList({ rides: [{ id: "a", status: "zzz" }] })).toThrow();
    expect(() => parseRideList({})).toThrow();
  });
});

describe("machine d'états de la course", () => {
  it("chaque statut a sa phase, son titre ; terminal seulement terminée/annulée", () => {
    const expected: Record<string, [string, string]> = {
      searching: ["searching", "Recherche d'un chauffeur"],
      accepted: ["assigned", "Karim a accepté votre course"],
      driver_en_route: ["enRoute", "Votre chauffeur est en route"],
      driver_arrived: ["arrived", "Votre chauffeur est arrivé"],
      in_progress: ["inProgress", "Course en cours"],
      completed: ["completed", "Course terminée"],
      cancelled: ["cancelled", "Course annulée"],
    };
    for (const [status, [phase, title]] of Object.entries(expected)) {
      const v = ride({ status });
      expect(phaseOf(v.status)).toBe(phase);
      expect(phaseTitle(v)).toBe(title);
      expect(isTerminal(v.status)).toBe(status === "completed" || status === "cancelled");
    }
  });
  it("annulation proposée tant que la course n'a pas démarré ; fiche chauffeur de l'acceptation à la fin", () => {
    expect(["searching", "accepted", "driver_en_route", "driver_arrived", "in_progress", "completed", "cancelled"].map((s) => showsCancel(ride({ status: s }).status))).toEqual([true, true, true, true, false, false, false]);
    expect(showsDriver(ride({ status: "searching" }))).toBe(false);
    expect(showsDriver(ride({ status: "accepted" }))).toBe(true);
    expect(showsDriver(ride({ status: "cancelled" }))).toBe(false);
    expect(showsDriver(ride({ status: "accepted" }, null))).toBe(false);
  });
  it("un état terminal ne ressuscite pas (lecture tardive)", () => {
    const cancelled = ride({ status: "cancelled" });
    expect(mergeRide(cancelled, ride({ status: "driver_en_route" }))).toBe(cancelled);
    const next = ride({ status: "in_progress" });
    expect(mergeRide(ride({ status: "driver_arrived" }), next)).toBe(next);
    expect(mergeRide(null, next)).toBe(next);
    expect(mergeRide(cancelled, ride({ id: "autre", status: "searching" })).id).toBe("autre");
  });
  it("messages d'annulation : client, admin, chauffeur après attente, faute de chauffeur ; frais du serveur", () => {
    const c = (by: string | null, feeCents: number) => ride({ status: "cancelled", cancellation: { by, feeCents, paymentOutcome: "captured" } });
    expect(cancelledMessage(c("client", 0))).toBe("Vous avez annulé la course. Aucun frais.");
    expect(cancelledMessage(c("client", 1000))).toContain("10,00 €");
    expect(cancelledMessage(c("admin", 0))).toContain("Izymoto");
    expect(cancelledMessage(c("driver_no_show", 4800))).toContain("48,00 €");
    expect(cancelledMessage(ride({ status: "cancelled", cancellation: null }))).toContain("Aucune somme n'est débitée");
    expect(phaseSubtitle(c("client", 0))).toBe(cancelledMessage(c("client", 0)));
  });
  it("heure d'arrivée : fournie par le serveur, jamais recalculée", () => {
    const now = Date.parse("2026-12-16T10:00:00.000Z");
    const eta = (iso: string, approximate = false, phase: "pickup" | "dropoff" = "pickup") => ({ arrivalAt: iso, approximate, phase });
    expect(etaText(null, now)).toBeNull();
    expect(etaText(eta("2026-12-16T10:04:10.000Z"), now)).toBe("Arrivée du chauffeur dans 4 min");
    expect(etaText(eta("2026-12-16T10:04:10.000Z", true), now)).toBe("Arrivée du chauffeur dans environ 4 min");
    expect(etaText(eta("2026-12-16T09:59:00.000Z"), now)).toBe("Arrivée du chauffeur imminente");
    expect(etaText(eta("2026-12-16T10:40:00.000Z", false, "dropoff"), now)).toBe("Arrivée à destination dans 40 min");
    expect(etaText(eta("2026-12-16T12:05:00.000Z"), now)).toBe("Arrivée du chauffeur vers 13 h 05");
    expect(etaText(eta("n'importe quoi"), now)).toBeNull();
  });
  it("cadrage de la carte selon l'étape", () => {
    const driverPos = { position: { lat: 48.9, lng: 2.4, heading: null, stale: false }, eta: null, route: null };
    const withDriver = (status: string) => ride({ status }, DRIVER, driverPos);
    expect(fitPoints(ride({ status: "searching" }))).toEqual([{ lat: 48.85, lng: 2.36 }, { lat: 48.72, lng: 2.37 }]);
    expect(fitPoints(withDriver("driver_en_route"))).toEqual([{ lat: 48.9, lng: 2.4 }, { lat: 48.85, lng: 2.36 }]);
    expect(fitPoints(withDriver("in_progress"))).toEqual([{ lat: 48.9, lng: 2.4 }, { lat: 48.72, lng: 2.37 }]);
    expect(fitPoints(ride({ status: "driver_en_route" }))).toEqual([{ lat: 48.85, lng: 2.36 }]);
    expect(fitPoints(ride({ status: "searching", departCoords: null, arriveeCoords: null }))).toEqual([]);
  });
});

describe("reprise au lancement", () => {
  const NOW = Date.parse("2026-12-16T10:00:00.000Z");
  const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
  const r = (id: string, status: RideView["status"], departureAt: string | null) => ({ id, status, departureAt });
  it("course en cours / arrivée / en route : toujours reprise, la plus avancée d'abord", () => {
    expect(pickActiveRide([r("a", "driver_en_route", at(-5)), r("b", "in_progress", at(-20))], NOW)?.id).toBe("b");
    expect(pickActiveRide([r("a", "accepted", at(5)), r("b", "driver_arrived", at(-1))], NOW)?.id).toBe("b");
    expect(pickActiveRide([r("far", "driver_en_route", at(500))], NOW)?.id).toBe("far");
  });
  it("recherche / acceptée : reprise seulement si le départ est dans l'heure (ou sans date)", () => {
    expect(pickActiveRide([r("a", "searching", at(0))], NOW)?.id).toBe("a");
    expect(pickActiveRide([r("a", "accepted", at(59))], NOW)?.id).toBe("a");
    expect(pickActiveRide([r("a", "accepted", null)], NOW)?.id).toBe("a");
    expect(pickActiveRide([r("a", "accepted", at(61)), r("b", "searching", at(24 * 60 * 5))], NOW)).toBeNull();
  });
  it("rien à reprendre : terminées, annulées, liste vide", () => {
    expect(pickActiveRide([], NOW)).toBeNull();
    expect(pickActiveRide([r("a", "completed", at(-60)), r("b", "cancelled", at(-5))], NOW)).toBeNull();
  });
});

describe("sondage de la course (5 s)", () => {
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
        return true;
      },
    };
  }
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

  it("première lecture immédiate, puis toutes les 5 s ; arrêt à l'état terminal", async () => {
    const t = fakeTimers();
    const values = ["searching", "accepted", "completed"];
    let n = 0;
    const seen: string[] = [];
    const p = createPoller<string>({ fetch: async () => values[n++]!, onData: (v) => seen.push(v), onError: () => undefined, isDone: (v) => v === "completed", timers: t.timers });
    p.start();
    await flush();
    expect(seen).toEqual(["searching"]);
    expect(t.pending()).toEqual([5000]);
    await t.fire(); await flush();
    await t.fire(); await flush();
    expect(seen).toEqual(["searching", "accepted", "completed"]);
    expect(t.pending()).toEqual([]);
    expect(p.isRunning()).toBe(false);
  });
  it("erreur provisoire : attente rallongée (10 s, 20 s), retour à 5 s après un succès", async () => {
    const t = fakeTimers();
    const results: Array<string | Error> = [new ClientApiError(0, "network", "x"), new ClientApiError(500, "server_error", "x"), "ok"];
    let n = 0;
    const errors: boolean[] = [];
    const p = createPoller<string>({
      fetch: async () => { const r = results[n++]; if (r instanceof Error) throw r; return r ?? "ok"; },
      onData: () => undefined, onError: (_e, fatal) => errors.push(fatal), isDone: () => false, timers: t.timers,
    });
    p.start(); await flush();
    expect(t.pending()).toEqual([10_000]);
    await t.fire(); await flush();
    expect(t.pending()).toEqual([20_000]);
    await t.fire(); await flush();
    expect(t.pending()).toEqual([5000]);
    expect(errors).toEqual([false, false]);
    expect([0, 1, 2, 5, 9].map((f) => nextDelay(5000, f))).toEqual([5000, 10_000, 20_000, 30_000, 30_000]);
  });
  it("erreur définitive (404, session) : arrêt sans réessai", async () => {
    for (const e of [new ClientApiError(404, "not_found", "x"), new ClientApiError(401, "unauthenticated", "x"), new ClientApiError(403, "not_client", "x")]) {
      const t = fakeTimers();
      const errors: boolean[] = [];
      const p = createPoller<string>({ fetch: async () => { throw e; }, onData: () => undefined, onError: (_e, f) => errors.push(f), isDone: () => false, timers: t.timers });
      p.start(); await flush();
      expect(errors).toEqual([true]);
      expect(t.pending()).toEqual([]);
      expect(p.isRunning()).toBe(false);
    }
    expect(isFatalPollError(new ClientApiError(429, "rate_limited", "x"))).toBe(false);
    expect(isFatalPollError(new Error("x"))).toBe(false);
  });
  it("stop() : plus aucune lecture ni réponse tardive prise en compte (écran quitté, arrière-plan)", async () => {
    const t = fakeTimers();
    let resolve!: (v: string) => void;
    const seen: string[] = [];
    const p = createPoller<string>({ fetch: () => new Promise<string>((r) => (resolve = r)), onData: (v) => seen.push(v), onError: () => undefined, isDone: () => false, timers: t.timers });
    p.start();
    p.stop();
    resolve("tardif");
    await flush();
    expect(seen).toEqual([]);
    expect(t.pending()).toEqual([]);
    const fetch = vi.fn(async () => "x");
    const q = createPoller<string>({ fetch, onData: () => undefined, onError: () => undefined, isDone: () => false, timers: fakeTimers().timers });
    q.start(); q.start(); q.refreshNow();
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("refreshNow() : lecture immédiate sans doubler la planification", async () => {
    const t = fakeTimers();
    const fetch = vi.fn(async () => "x");
    const p = createPoller<string>({ fetch, onData: () => undefined, onError: () => undefined, isDone: () => false, timers: t.timers });
    p.start(); await flush();
    p.refreshNow(); await flush();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(t.pending()).toEqual([5000]);
  });
});

describe("annulation (dryRun -> confirmation -> annulation)", () => {
  const quote = (feeCents: number) => ({ cancellable: true, feeCents, message: feeCents ? "Annuler maintenant vous coûtera 10,00 €." : "Annulation gratuite.", freeUntil: null });
  const run = (events: Parameters<typeof cancelReducer>[1][], from: CancelState = CANCEL_IDLE) => events.reduce(cancelReducer, from);

  it("parcours nominal : ouverture, aperçu, confirmation, envoi, fermeture", () => {
    let s = run([{ type: "open" }]);
    expect(s).toEqual({ step: "loading" });
    s = run([{ type: "quote", quote: quote(1000) }], s);
    expect(s).toMatchObject({ step: "confirm", quote: { feeCents: 1000 } });
    s = run([{ type: "submit" }], s);
    expect(s).toMatchObject({ step: "submitting" });
    expect(run([{ type: "done" }], s)).toEqual(CANCEL_IDLE);
  });
  it("un second « submit » / « open » est ignoré (pas de double envoi), pas de fermeture pendant l'envoi", () => {
    const submitting = run([{ type: "open" }, { type: "quote", quote: quote(0) }, { type: "submit" }]);
    expect(run([{ type: "submit" }, { type: "open" }, { type: "close" }], submitting)).toBe(submitting);
    expect(run([{ type: "submit" }])).toEqual(CANCEL_IDLE);
  });
  it("aperçu non annulable : message, pas de confirmation possible", () => {
    const s = run([{ type: "open" }, { type: "quote", quote: { cancellable: false, feeCents: 0, message: "La course a démarré.", freeUntil: null } }]);
    expect(s).toEqual({ step: "error", message: "La course a démarré." });
    expect(run([{ type: "submit" }], s)).toBe(s);
  });
  it("fee_changed : nouveau montant à reconfirmer ; contact_support ; paiement à retenter ; erreur", () => {
    const confirming = run([{ type: "open" }, { type: "quote", quote: quote(0) }, { type: "submit" }]);
    const changed = classifyCancelError(new ClientApiError(409, "fee_changed", "x", { newFeeCents: 1000, message: "Annuler maintenant vous coûtera 10,00 €." }));
    expect(changed.kind).toBe("fee_changed");
    const s = run([{ type: "failure", failure: changed }], confirming);
    expect(s).toMatchObject({ step: "confirm", quote: { feeCents: 1000 }, note: expect.stringContaining("changé") });
    expect(confirmLabel((s as { quote: ReturnType<typeof quote> }).quote)).toBe("Annuler (10,00 €)");
    expect(confirmLabel(quote(0))).toBe("Annuler la course");

    expect(run([{ type: "failure", failure: classifyCancelError(new ClientApiError(409, "contact_support", "x")) }], confirming)).toMatchObject({ step: "support" });
    const retry = run([{ type: "failure", failure: classifyCancelError(new ClientApiError(502, "payment_provider_failed", "x")) }], confirming);
    expect(retry).toMatchObject({ step: "retry", quote: { feeCents: 0 } });
    expect(run([{ type: "submit" }], retry)).toMatchObject({ step: "submitting" });
    expect(run([{ type: "failure", failure: classifyCancelError(new ClientApiError(0, "network", "x")) }], confirming)).toMatchObject({ step: "error" });
    expect(classifyCancelError(new ClientApiError(409, "not_cancellable", "La course a démarré."))).toEqual({ kind: "not_cancellable", message: "La course a démarré." });
    expect(classifyCancelError(new ClientApiError(409, "fee_changed", "x", { newFeeCents: "abc" })).kind).toBe("error");
    expect(classifyCancelError(new Error("boom")).kind).toBe("error");
  });
  it("lecteurs : frais entiers positifs, statut annulé obligatoire", () => {
    expect(parseCancelQuote({ cancellable: true, feeCents: 1000, rule: "immediate_after_grace", message: "ok" })).toMatchObject({ feeCents: 1000, cancellable: true });
    for (const bad of [null, {}, { cancellable: true, feeCents: -1 }, { cancellable: true, feeCents: 1.5 }, { cancellable: "oui", feeCents: 0 }, { cancellable: true, feeCents: 9e9 }]) {
      expect(() => parseCancelQuote(bad), JSON.stringify(bad)).toThrow();
    }
    expect(parseCancelResult({ status: "cancelled", feeCents: 0, paymentOutcome: "released" })).toEqual({ feeCents: 0, paymentOutcome: "released" });
    expect(() => parseCancelResult({ status: "ok", feeCents: 0 })).toThrow();
    expect(confirmText(quote(1000))).toContain("10,00");
    expect(confirmText({ cancellable: true, feeCents: 1000, message: "", freeUntil: null })).toContain("10,00");
  });
  it("appels API : dryRun d'abord, puis annulation avec les frais affichés ; jeton Bearer, aucun identifiant de compte", async () => {
    const calls: { url: string; method: string; body: string | undefined; auth: string | undefined }[] = [];
    const responses = [{ cancellable: true, feeCents: 1000, message: "m" }, { status: "cancelled", feeCents: 1000, rule: "immediate_after_grace", paymentOutcome: "captured" }];
    const fetchImpl: FetchImpl = async (url, init) => {
      calls.push({ url, method: init.method, body: init.body, auth: init.headers.Authorization });
      return { ok: true, status: 200, json: async () => responses[calls.length - 1] };
    };
    const api = endpoints(createClientApi({ baseUrl: BASE, getToken: async () => "jeton-firebase", fetchImpl }));
    expect((await api.cancelPreview("card_pi_1")).feeCents).toBe(1000);
    expect((await api.cancelRide("card_pi_1", 1000)).paymentOutcome).toBe("captured");
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", `${BASE}/api/client/rides/card_pi_1/cancel`, '{"dryRun":true}'],
      ["POST", `${BASE}/api/client/rides/card_pi_1/cancel`, '{"expectedFeeCents":1000}'],
    ]);
    expect(calls.every((c) => c.auth === "Bearer jeton-firebase")).toBe(true);
    expect(calls.map((c) => c.body).join("")).not.toMatch(/uid|userId|companyId|driverId/i);
    await expect(api.cancelPreview("../x")).rejects.toThrow();
    await expect(api.ride("a/b")).rejects.toThrow();
    await expect(api.shareRide("")).rejects.toThrow();
  });
  it("lecture de la course et de la liste : GET avec jeton, paramètres de liste", async () => {
    const calls: { url: string; method: string }[] = [];
    const fetchImpl: FetchImpl = async (url, init) => {
      calls.push({ url, method: init.method });
      return { ok: true, status: 200, json: async () => (url.includes("scope=") ? { rides: [] } : RAW()) };
    };
    const api = endpoints(createClientApi({ baseUrl: BASE, getToken: async () => "t", fetchImpl }));
    expect((await api.ride("card_pi_1")).status).toBe("driver_en_route");
    expect(await api.upcomingRides()).toEqual([]);
    expect(calls).toEqual([
      { url: `${BASE}/api/client/rides/card_pi_1`, method: "GET" },
      { url: `${BASE}/api/client/rides?scope=upcoming&limit=10`, method: "GET" },
    ]);
  });
  it("partage : POST avec corps vide, lien du serveur validé", async () => {
    const calls: { url: string; method: string; body: string | undefined }[] = [];
    const fetchImpl: FetchImpl = async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      return { ok: true, status: 200, json: async () => ({ url: `https://izymoto.com/t/${TOKEN}`, token: TOKEN }) };
    };
    const api = endpoints(createClientApi({ baseUrl: BASE, getToken: async () => "t", fetchImpl }));
    expect((await api.shareRide("card_pi_1")).token).toBe(TOKEN);
    expect(calls).toEqual([{ url: `${BASE}/api/client/rides/card_pi_1/share`, method: "POST", body: "{}" }]);
  });
});

describe("partage du trajet", () => {
  const URL_OK = `https://izymoto.com/t/${TOKEN}`;
  it("lien du serveur : https, chemin exact /t/{jeton}, jeton cohérent", () => {
    expect(parseShareLink({ url: URL_OK, token: TOKEN })).toEqual({ url: URL_OK, token: TOKEN });
    for (const bad of [
      { url: `http://izymoto.com/t/${TOKEN}`, token: TOKEN },
      { url: `https://izymoto.com/t/${TOKEN}?x=1`, token: TOKEN },
      { url: `https://izymoto.com/t/${TOKEN}#f`, token: TOKEN },
      { url: `https://izymoto.com/autre/${TOKEN}`, token: TOKEN },
      { url: `https://izymoto.com/t/${TOKEN}`, token: TOKEN2 },
      { url: `https://user@izymoto.com/t/${TOKEN}`, token: TOKEN },
      { url: `javascript:alert(1)//t/${TOKEN}`, token: TOKEN },
      { url: URL_OK, token: "court" },
      { url: 12, token: TOKEN },
      null,
    ]) expect(() => parseShareLink(bad), JSON.stringify(bad)).toThrow();
    expect(shareMessage(URL_OK)).toContain(URL_OK);
  });
  it("mémoire locale jeton -> course : par compte, bornée, entrées douteuses écartées", async () => {
    const data = new Map<string, string>();
    const store = { getItem: async (k: string) => data.get(k) ?? null, setItem: async (k: string, v: string) => void data.set(k, v), removeItem: async (k: string) => void data.delete(k) };
    const mine = createShareStore(store, "uid-1");
    await mine.remember(TOKEN, "card_pi_1");
    expect(await mine.rideFor(TOKEN)).toBe("card_pi_1");
    expect(await mine.rideFor(TOKEN2)).toBeNull();
    expect(await createShareStore(store, "uid-2").rideFor(TOKEN)).toBeNull();
    await mine.remember("../x", "card_pi_1");
    await mine.remember(TOKEN2, "../x");
    expect(parseShares(data.get("izymoto.client.shares.uid-1")!)).toEqual({ [TOKEN]: "card_pi_1" });
    await mine.clear();
    expect(await mine.rideFor(TOKEN)).toBeNull();
    expect(parseShares("pas du json")).toEqual({});
    expect(parseShares(JSON.stringify([TOKEN]))).toEqual({});
    let many: Record<string, string> = {};
    for (let i = 0; i < 15; i++) many = addShare(many, String(i).padStart(43, "x"), `r${i}`);
    expect(Object.keys(many)).toHaveLength(10);
    expect(Object.values(many)[9]).toBe("r14");
  });
  it("vue publique : champs affichables seulement ; lien mort = 404 ; aucun en-tête d'identification", async () => {
    const view = { view: { status: "driver_en_route", stepLabel: "Chauffeur en route", driverFirstName: "Karim", moto: { brand: "Honda", model: "Gold Wing", color: "Noir", plate: "AB-123-CD" }, etaAt: "2026-12-16T10:05:00.000Z", etaApproximate: true } };
    expect(parsePublicShare(view)).toEqual({ stepLabel: "Chauffeur en route", driverFirstName: "Karim", moto: "Honda Gold Wing Noir", plate: "AB-123-CD", etaAt: "2026-12-16T10:05:00.000Z", etaApproximate: true });
    expect(() => parsePublicShare({})).toThrow();
    let seen: { url: string; init: RequestInit } | null = null;
    const ok = (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(JSON.stringify(view), { status: 200 }); }) as unknown as typeof fetch;
    expect((await fetchPublicShare(BASE, TOKEN, ok)).driverFirstName).toBe("Karim");
    expect(seen!.url).toBe(`${BASE}/t/${TOKEN}/vue`);
    expect(JSON.stringify(seen!.init.headers)).not.toMatch(/authorization|bearer/i);
    expect(seen!.init.redirect).toBe("error");
    const dead = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    await expect(fetchPublicShare(BASE, TOKEN, dead)).rejects.toMatchObject({ status: 404, code: "unavailable" });
    await expect(fetchPublicShare(BASE, "../x", ok)).rejects.toMatchObject({ status: 404 });
    await expect(fetchPublicShare("http://evil.test", TOKEN, ok)).rejects.toThrow();
  });
  it("hôtes des liens universels : hôte https du serveur seulement", () => {
    expect(linkHostsFor("https://izymoto.com")).toEqual(["izymoto.com"]);
    expect(linkHostsFor("https://Izymoto-Staging.vercel.app/")).toEqual(["izymoto-staging.vercel.app"]);
    expect(linkHostsFor("http://localhost:3000")).toEqual([]);
    expect(linkHostsFor(undefined)).toEqual([]);
    expect(linkHostsFor("n'importe quoi")).toEqual([]);
  });
});

describe("liens universels /t/{jeton} et liens profonds", () => {
  const hosts = ["izymoto.com"];
  it("lien de partage : écran de suivi, sur l'hôte configuré uniquement", () => {
    expect(parseClientDeepLink(`https://izymoto.com/t/${TOKEN}`, { hosts })).toBe(`/suivi/${TOKEN}`);
    expect(parseClientDeepLink(`https://IZYMOTO.com/t/${TOKEN}/`, { hosts })).toBe(`/suivi/${TOKEN}`);
    expect(parseClientDeepLink(`https://izymoto.com/t/${TOKEN}?x=1#y`, { hosts })).toBe(`/suivi/${TOKEN}`);
    expect(parseClientDeepLink(`izymoto-client://t/${TOKEN}`)).toBe(`/suivi/${TOKEN}`);
    expect(parseClientDeepLink(`izymoto-client-staging://t/${TOKEN}`)).toBe(`/suivi/${TOKEN}`);
    expect(parseClientDeepLink(`/t/${TOKEN}`)).toBe(`/suivi/${TOKEN}`);
  });
  it("tout le reste -> accueil : autre hôte, http, port, identifiants, jeton douteux, autre chemin, sans hôte configuré", () => {
    const hostile = [
      `https://evil.test/t/${TOKEN}`, `https://izymoto.com.evil.test/t/${TOKEN}`, `http://izymoto.com/t/${TOKEN}`, `https://izymoto.com:8443/t/${TOKEN}`,
      `https://user:pw@izymoto.com/t/${TOKEN}`, `https://izymoto.com@evil.test/t/${TOKEN}`, "https://izymoto.com/t/court", `https://izymoto.com/t/${TOKEN}x`,
      `https://izymoto.com/t/${TOKEN}/extra`, "https://izymoto.com/t/", "https://izymoto.com/", "https://izymoto.com/aide", "https://izymoto.com/compte",
      "https://izymoto.com/chauffeur/profil", `https://izymoto.com/t/..%2f${TOKEN}`, "https://izymoto.com/course?id=card_pi_1", "https://izymoto.com/suivi/" + TOKEN,
      "izymoto-client://course?id=card_pi_1", `izymoto-client://suivi/${TOKEN}`, "izymoto-client://t/court", `izymoto-client://t/${TOKEN}/x`,
    ];
    for (const url of hostile) expect(parseClientDeepLink(url, { hosts }), url).toBe("/");
    expect(parseClientDeepLink(`https://izymoto.com/t/${TOKEN}`)).toBe("/");
    expect(parseClientDeepLink(`https://izymoto.com/t/${TOKEN}`, { hosts: [] })).toBe("/");
  });
  it("liste blanche existante inchangée (compte, aide)", () => {
    expect(parseClientDeepLink("izymoto-client://aide")).toBe("/aide");
    expect(parseClientDeepLink("/compte")).toBe("/compte");
    expect(parseClientDeepLink("izymoto-client://stripe-redirect")).toBe("/");
  });
  it("notification -> course : types connus et identifiant sain seulement", () => {
    for (const type of ["ride_accepted", "ride_en_route", "ride_arrived", "ride_started", "ride_completed", "ride_cancelled"]) {
      expect(courseHrefFromNotification({ type, bookingId: "card_pi_3Abc" })).toBe("/course?id=card_pi_3Abc");
    }
    expect(courseHref("a_b-1")).toBe("/course?id=a_b-1");
    for (const data of [null, undefined, "x", [], {}, { type: "ride_available", bookingId: "x" }, { type: "push_verify", bookingId: "x" }, { type: "ride_accepted" }, { type: "ride_accepted", bookingId: "../x" }, { type: "ride_accepted", bookingId: "a?b=1" }, { type: "ride_accepted", bookingId: "a b" }, { type: "ride_accepted", bookingId: 12 }, { type: "ride_accepted", bookingId: "x".repeat(201) }]) {
      expect(courseHrefFromNotification(data), JSON.stringify(data)).toBeNull();
    }
  });
  it("notifications de course : affichées seulement avec un compte actif ; destinataire différent masqué", () => {
    const isVerify = (d: unknown) => (d as { type?: string })?.type === "push_verify";
    expect(shouldDisplayNotification("u1", { type: "ride_accepted", bookingId: "a" }, isVerify)).toBe(true);
    expect(shouldDisplayNotification(null, { type: "ride_accepted", bookingId: "a" }, isVerify)).toBe(false);
    expect(shouldDisplayNotification("u1", { type: "ride_accepted", recipientUid: "u2" }, isVerify)).toBe(false);
  });
});
