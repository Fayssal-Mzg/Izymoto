// Lot « IBAN journalisé » : POST /api/driver/bank, routes admin /api/admin/drivers/[uid]/bank (+ history),
// journal auditLogs, e-mail, quota, connexion récente, pseudonymisation à la suppression du compte.
// Émulateurs Firestore + Auth (demo-izymoto) ; jetons forgés pour maîtriser auth_time ; Resend et Stripe simulés.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

const stripeMock = vi.hoisted(() => ({
  customers: { del: vi.fn() },
  paymentIntents: { capture: vi.fn(), create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn() },
}));
vi.mock("@/lib/stripe-server", () => ({ stripe: stripeMock }));
const sendMock = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({ Resend: class { emails = { send: sendMock }; } }));

import { POST as bankRoute } from "@/app/api/driver/bank/route";
import { GET as adminGet, POST as adminPost } from "@/app/api/admin/drivers/[uid]/bank/route";
import { GET as adminHistory } from "@/app/api/admin/drivers/[uid]/bank/history/route";
import { POST as deleteSelf } from "@/app/api/account/delete/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc, signInAgain } from "./helpers";

process.env.RESEND_API_KEY = "re_test";

const db = () => getAdminFirestore();
let n = 0;
const uniqueEmail = (p: string) => `${p}-${++n}@test.dev`;

const FR = "FR7630006000011234567890189";
const DE = "DE89370400440532013000";
const GB = "GB82WEST12345698765432";
const CH = "CH9300762011623852957";
const HOLDER = "Jean Dupont";
const SECRET_PARTS = ["30006000011234567890189", "1234567890", "370400440532013000", "WEST12345698765432", HOLDER];

// JWT non signé (accepté par l'émulateur Auth) avec un auth_time choisi ; validSince ramené à 1 (voir account-delete.test.ts).
async function forgeToken(uid: string, authTimeSecondsAgo: number): Promise<string> {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099";
  const r = await fetch(`http://${host}/identitytoolkit.googleapis.com/v1/projects/demo-izymoto/accounts:update`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer owner" },
    body: JSON.stringify({ localId: uid, validSince: "1" }),
  });
  if (!r.ok) throw new Error(`accounts:update KO (${r.status})`);
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({
    iss: "https://securetoken.google.com/demo-izymoto",
    aud: "demo-izymoto",
    auth_time: now - authTimeSecondsAgo,
    user_id: uid,
    sub: uid,
    iat: now - 10,
    exp: now + 3600,
    firebase: { identities: {}, sign_in_provider: "password" },
  })}.`;
}

interface Actor {
  uid: string;
  email: string;
}
const OLD = 20 * 60;
const RECENT = 4 * 60;
const STALE = 6 * 60;

async function mkDriver(label: string, over: Record<string, unknown> = {}): Promise<Actor> {
  const u = await createAuthUser(uniqueEmail(label));
  await seedUserDoc(u.uid, { email: u.email, isAdmin: false, role: "driver" });
  await db().collection("drivers").doc(u.uid).set({
    uid: u.uid,
    email: u.email,
    firstName: "Paul",
    status: "pending",
    availability: "offline",
    documents: {},
    bank: { iban: "", bic: "", accountHolder: "" },
    ...over,
  });
  return { uid: u.uid, email: u.email };
}
async function mkAdmin(): Promise<Actor> {
  const u = await createAuthUser(uniqueEmail("admin"));
  await seedUserDoc(u.uid, { email: u.email, isAdmin: true });
  return { uid: u.uid, email: u.email };
}

const post = (token: string | undefined, body: Record<string, unknown>) =>
  bankRoute(jsonRequest("/api/driver/bank", { token, body }));
const valid = (iban = FR, extra: Record<string, unknown> = {}) => ({ iban, bic: "AGRIFRPP", accountHolder: HOLDER, ...extra });
const driverDoc = async (uid: string) => (await db().collection("drivers").doc(uid).get()).data()!;
const allAudits = async () => (await db().collection("auditLogs").get()).docs.map((d) => d.data());
const auditsOf = async (action: string) => (await allAudits()).filter((a) => a.action === action);
const adminReq = (method: string, uid: string, token?: string, body?: Record<string, unknown>) =>
  jsonRequest(`/api/admin/drivers/${uid}/bank`, { method, token, body });

async function setBank(a: Actor, secondsAgo: number, body: Record<string, unknown>) {
  return post(await forgeToken(a.uid, secondsAgo), body);
}

beforeEach(async () => {
  await resetEmulators();
  sendMock.mockReset();
  sendMock.mockResolvedValue({ data: { id: "email_test" }, error: null });
});

describe("POST /api/driver/bank", () => {
  it("401 sans jeton ; 404 sans fiche ; 403 selon le statut", async () => {
    expect((await post(undefined, valid())).status).toBe(401);
    const noDoc = await createAuthUser(uniqueEmail("nodoc"));
    expect((await post(noDoc.idToken, valid())).status).toBe(404);
    for (const status of ["rejected", "deleted", "suspended"]) {
      const d = await mkDriver(status, { status });
      const res = await setBank(d, OLD, valid());
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("BANK_LOCKED");
      expect((await driverDoc(d.uid)).bank.iban).toBe("");
    }
    expect(await allAudits()).toHaveLength(0);
  });

  it("ignore tout identifiant du corps : seule la fiche du jeton est écrite", async () => {
    const me = await mkDriver("me");
    const other = await mkDriver("other", { bank: { iban: DE, bic: "", accountHolder: "Autre Chauffeur" } });
    const res = await setBank(me, OLD, { ...valid(), uid: other.uid, userId: other.uid, driverId: other.uid, targetUid: other.uid });
    expect(res.status).toBe(200);
    expect((await driverDoc(me.uid)).bank.iban).toBe(FR);
    expect((await driverDoc(other.uid)).bank).toEqual({ iban: DE, bic: "", accountHolder: "Autre Chauffeur" });
  });

  it("première saisie (pending, connexion ancienne) : fiche, journal masqué, e-mail à 4 caractères, réponse sans IBAN complet", async () => {
    const me = await mkDriver("first");
    const res = await setBank(me, OLD, valid(FR.toLowerCase().replace(/(.{4})/g, "$1 ")));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    const json = JSON.parse(text);
    expect(json).toMatchObject({ changed: true, notified: true, bank: { ibanMasked: "FR76 •••• 0189", bic: "AGRIFRPP", accountHolder: HOLDER } });
    for (const part of ["30006000011234567890189", "1234567890"]) expect(text).not.toContain(part);

    const bank = (await driverDoc(me.uid)).bank;
    expect(bank).toMatchObject({ iban: FR, bic: "AGRIFRPP", accountHolder: HOLDER, updatedBy: me.uid });
    expect(bank.updatedAt).toBeInstanceOf(Timestamp);

    const logs = await auditsOf("driver.bank.update");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      actorUid: me.uid,
      actorRole: "driver",
      targetUid: me.uid,
      details: { from: { ibanMasked: null, country: null }, to: { ibanMasked: "FR76 •••• 0189", country: "FR" }, firstEntry: true, bicChanged: true, holderChanged: true },
    });
    const dump = JSON.stringify(await allAudits());
    for (const part of SECRET_PARTS) expect(dump).not.toContain(part);
    expect(dump).not.toContain("AGRIFRPP");

    expect(sendMock).toHaveBeenCalledTimes(1);
    const mail = sendMock.mock.calls[0][0];
    expect(mail.to).toEqual([me.email]);
    expect(mail.html).toContain("•••• 0189");
    expect(mail.html).toContain("par vous");
    for (const part of [...SECRET_PARTS, "FR76"]) expect(mail.html).not.toContain(part);
    expect(mail.subject).not.toContain("0189");
  });

  it("changement d'un IBAN existant : connexion de 6 min refusée sans rien écrire ; de 4 min acceptée", async () => {
    const me = await mkDriver("chg", { status: "active", bank: { iban: FR, bic: "", accountHolder: HOLDER } });
    const res = await setBank(me, STALE, valid(DE));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("RECENT_LOGIN_REQUIRED");
    expect((await driverDoc(me.uid)).bank.iban).toBe(FR);
    expect(await allAudits()).toHaveLength(0);
    expect(sendMock).not.toHaveBeenCalled();

    const ok = await setBank(me, RECENT, valid(DE));
    expect(ok.status).toBe(200);
    expect((await driverDoc(me.uid)).bank.iban).toBe(DE);
    const [log] = await auditsOf("driver.bank.update");
    expect(log.details).toMatchObject({ from: { ibanMasked: "FR76 •••• 0189", country: "FR" }, to: { ibanMasked: "DE89 •••• 3000", country: "DE" }, firstEntry: false });
    const dump = JSON.stringify(await allAudits());
    for (const part of SECRET_PARTS) expect(dump).not.toContain(part);
  });

  it("connexion récente aussi exigée pour un compte actif sans IBAN, ou avec un IBAN non textuel (première saisie réservée aux comptes pending sans IBAN)", async () => {
    const active = await mkDriver("activefirst", { status: "active" });
    const res = await setBank(active, OLD, valid());
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("RECENT_LOGIN_REQUIRED");
    const odd = await mkDriver("oddiban", { bank: { iban: 12345, bic: "", accountHolder: "" } });
    expect((await setBank(odd, OLD, valid())).status).toBe(401);
    expect((await driverDoc(odd.uid)).bank.iban).toBe(12345);
    expect(await allAudits()).toHaveLength(0);
    expect((await setBank(odd, RECENT, valid())).status).toBe(200);
    expect((await setBank(active, RECENT, valid())).status).toBe(200);
  });

  it("envoi identique : changed false, rien d'écrit, pas de journal, pas d'e-mail (même avec une connexion ancienne)", async () => {
    const me = await mkDriver("same", { bank: { iban: FR, bic: "AGRIFRPP", accountHolder: HOLDER } });
    const res = await setBank(me, OLD, valid());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ changed: false });
    expect(await allAudits()).toHaveLength(0);
    expect(sendMock).not.toHaveBeenCalled();
    expect((await driverDoc(me.uid)).bank.updatedAt).toBeUndefined();
  });

  it("refuse clé fausse, hors SEPA, non ASCII, BIC et titulaire invalides, sans rien écrire ni compter", async () => {
    const me = await mkDriver("bad");
    const cases: Array<[Record<string, unknown>, string]> = [
      [valid("FR7630006000011234567890188"), "INVALID_IBAN"],
      [valid("BR1800360305000010009795493C1"), "IBAN_COUNTRY_NOT_ALLOWED"],
      [valid("ＦＲ7630006000011234567890189"), "INVALID_IBAN"],
      [valid(12 as unknown as string), "INVALID_IBAN"],
      [valid(FR, { bic: "XX" }), "INVALID_BIC"],
      [valid(FR, { accountHolder: "<script>alert(1)</script>" }), "INVALID_HOLDER"],
      [valid(FR, { accountHolder: "" }), "INVALID_HOLDER"],
    ];
    for (const [body, code] of cases) {
      const res = await setBank(me, OLD, body);
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe(code);
    }
    expect((await driverDoc(me.uid)).bank.iban).toBe("");
    expect((await driverDoc(me.uid)).bankChangeQuota).toBeUndefined();
    expect(await allAudits()).toHaveLength(0);
  });

  it("plafond : le 4e changement en 24 h donne 429 ; après 24 h c'est de nouveau possible", async () => {
    const me = await mkDriver("quota", { status: "active" });
    for (const iban of [FR, DE, GB]) expect((await setBank(me, RECENT, valid(iban))).status).toBe(200);
    const blocked = await setBank(me, RECENT, valid(CH));
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).code).toBe("RATE_LIMITED");
    expect((await driverDoc(me.uid)).bank.iban).toBe(GB);
    expect(await auditsOf("driver.bank.update")).toHaveLength(3);

    const q = (await driverDoc(me.uid)).bankChangeQuota as { windowStart: number; count: number };
    await db().collection("drivers").doc(me.uid).update({ bankChangeQuota: { windowStart: q.windowStart - 25 * 3600_000, count: q.count } });
    expect((await setBank(me, RECENT, valid(CH))).status).toBe(200);
    expect((await driverDoc(me.uid)).bankChangeQuota.count).toBe(1);
  });

  it("Resend en échec : 200 notified false, journal notify_failed, aucune donnée bancaire dans les journaux ni la console", async () => {
    const spies = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")];
    sendMock.mockResolvedValue({ data: null, error: { message: `refus ${FR}` } });
    const me = await mkDriver("mailfail");
    const res = await setBank(me, OLD, valid());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ changed: true, notified: false });
    expect((await driverDoc(me.uid)).bank.iban).toBe(FR);
    const [failed] = await auditsOf("driver.bank.notify_failed");
    expect(failed).toMatchObject({ actorUid: me.uid, targetUid: me.uid, details: {} });
    const out = JSON.stringify(spies.flatMap((s) => s.mock.calls)) + JSON.stringify(await allAudits());
    for (const part of [...SECRET_PARTS, "refus"]) expect(out).not.toContain(part);
    spies.forEach((s) => s.mockRestore());
  });

  it("IBAN déjà présent chez un autre chauffeur : signalé dans le journal, sans refus", async () => {
    await mkDriver("owner", { bank: { iban: FR, bic: "", accountHolder: "Autre" } });
    const me = await mkDriver("dup");
    expect((await setBank(me, OLD, valid())).status).toBe(200);
    const [log] = await auditsOf("driver.bank.update");
    expect(log.details.ibanSharedWithOtherDriver).toBe(true);
    const solo = await mkDriver("solo");
    expect((await setBank(solo, OLD, valid(DE))).status).toBe(200);
    const logs = await auditsOf("driver.bank.update");
    expect(logs.filter((l) => l.details.ibanSharedWithOtherDriver === true)).toHaveLength(1);
  });
});

describe("routes admin", () => {
  it("non-admin : 403 sur GET, POST et historique ; sans jeton : 401", async () => {
    const target = await mkDriver("target", { bank: { iban: FR, bic: "", accountHolder: HOLDER } });
    const intruder = await mkDriver("intruder");
    const token = await forgeToken(intruder.uid, 10);
    expect((await adminGet(adminReq("GET", target.uid, token), { params: { uid: target.uid } })).status).toBe(403);
    expect((await adminPost(adminReq("POST", target.uid, token, { ...valid(DE), reason: "x" }), { params: { uid: target.uid } })).status).toBe(403);
    expect((await adminHistory(adminReq("GET", target.uid, token), { params: { uid: target.uid } })).status).toBe(403);
    expect((await adminGet(adminReq("GET", target.uid), { params: { uid: target.uid } })).status).toBe(401);
    expect((await driverDoc(target.uid)).bank.iban).toBe(FR);
    expect(await allAudits()).toHaveLength(0);
  });

  it("GET : IBAN en clair, no-store, entrée admin.bank.read ; uid invalide 400 ; fiche absente 404", async () => {
    const target = await mkDriver("read", { bank: { iban: FR, bic: "AGRIFRPP", accountHolder: HOLDER } });
    const admin = await mkAdmin();
    const token = await forgeToken(admin.uid, 10);
    const res = await adminGet(adminReq("GET", target.uid, token), { params: { uid: target.uid } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ iban: FR, bic: "AGRIFRPP", accountHolder: HOLDER });
    const [log] = await auditsOf("admin.bank.read");
    expect(log).toMatchObject({ actorUid: admin.uid, actorRole: "admin", targetUid: target.uid });
    expect(JSON.stringify(log)).not.toContain("3000600001");
    expect((await adminGet(adminReq("GET", "a/b", token), { params: { uid: "a/b" } })).status).toBe(400);
    expect((await adminGet(adminReq("GET", "inconnu", token), { params: { uid: "inconnu" } })).status).toBe(404);
  });

  it("POST : motif obligatoire (400), connexion ancienne (401), puis écriture journalisée role admin + e-mail", async () => {
    const target = await mkDriver("edit", { status: "suspended", bank: { iban: FR, bic: "", accountHolder: HOLDER } });
    const admin = await mkAdmin();
    const call = async (secondsAgo: number, body: Record<string, unknown>) =>
      adminPost(adminReq("POST", target.uid, await forgeToken(admin.uid, secondsAgo), body), { params: { uid: target.uid } });

    expect((await call(10, valid(DE))).status).toBe(400);
    expect((await call(10, { ...valid(DE), reason: "   " })).status).toBe(400);
    expect((await call(10, { ...valid(DE), reason: "x".repeat(501) })).status).toBe(400);
    const stale = await call(STALE, { ...valid(DE), reason: "Demande du chauffeur" });
    expect(stale.status).toBe(401);
    expect((await stale.json()).code).toBe("RECENT_LOGIN_REQUIRED");
    expect((await driverDoc(target.uid)).bank.iban).toBe(FR);
    expect(await allAudits()).toHaveLength(0);

    const ok = await call(10, { ...valid(DE), reason: "Demande du chauffeur par e-mail" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ changed: true, bank: { ibanMasked: "DE89 •••• 3000" } });
    expect((await driverDoc(target.uid)).bank).toMatchObject({ iban: DE, updatedBy: admin.uid });
    const [log] = await auditsOf("driver.bank.update");
    expect(log).toMatchObject({ actorUid: admin.uid, actorRole: "admin", targetUid: target.uid, details: { reason: "Demande du chauffeur par e-mail" } });
    expect(sendMock.mock.calls[0][0].html).toContain("par l'équipe Izymoto");
    expect(sendMock.mock.calls[0][0].html).toContain("•••• 3000");
    for (const part of SECRET_PARTS) expect(JSON.stringify(await allAudits())).not.toContain(part);
    // Le chauffeur suspendu, lui, ne peut pas modifier.
    expect((await setBank(target, RECENT, valid(GB))).status).toBe(403);
  });

  it("historique : valeurs masquées seulement, tri du plus récent au plus ancien, autres chauffeurs exclus", async () => {
    const target = await mkDriver("hist", { status: "active" });
    const other = await mkDriver("histother", { status: "active" });
    const admin = await mkAdmin();
    await setBank(target, RECENT, valid(FR));
    await setBank(other, RECENT, valid(CH));
    await setBank(target, RECENT, valid(DE));
    await adminGet(adminReq("GET", target.uid, await forgeToken(admin.uid, 10)), { params: { uid: target.uid } });
    await db().collection("auditLogs").add({ action: "admin.document.read", targetUid: target.uid, details: {}, at: Timestamp.now() });

    const res = await adminHistory(adminReq("GET", target.uid, await forgeToken(admin.uid, 10)), { params: { uid: target.uid } });
    expect(res.status).toBe(200);
    const text = await res.text();
    for (const part of [...SECRET_PARTS, "AGRIFRPP", "CH93"]) expect(text).not.toContain(part);
    const { entries } = JSON.parse(text) as { entries: Array<{ action: string; at: string }> };
    expect(entries.map((e) => e.action).sort()).toEqual(["admin.bank.read", "driver.bank.update", "driver.bank.update"]);
    const times = entries.map((e) => Date.parse(e.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });
});

describe("suppression de compte", () => {
  it("les entrées driver.bank.* sont pseudonymisées (acteur et cible)", async () => {
    process.env.FIREBASE_STORAGE_EMULATOR_HOST = "127.0.0.1:9199";
    process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET = "demo-izymoto.appspot.com";
    const me = await mkDriver("gone");
    await setBank(me, OLD, valid());
    const fresh = await signInAgain(me.email);
    const del = await deleteSelf(jsonRequest("/api/account/delete", { token: fresh.idToken }));
    const delBody = await del.clone().text();
    expect(del.status, delBody).toBe(200);
    const logs = await auditsOf("driver.bank.update");
    expect(logs).toHaveLength(1);
    expect(logs[0].actorUid).toMatch(/^supprime_/);
    expect(logs[0].targetUid).toMatch(/^supprime_/);
    expect(JSON.stringify(logs)).not.toContain(me.uid);
    const fiche = (await db().collection("drivers").doc(me.uid).get()).data()!;
    expect(fiche.status).toBe("deleted");
    expect(fiche.bank).toBeUndefined();
    delete process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
  });
});
