// QA du lot « IBAN journalisé » : concurrence, normalisation, uid hostiles dans les routes admin,
// confidentialité du journal (jamais d'IBAN complet, de BIC ni de titulaire). Émulateurs demo-izymoto ; Resend et Stripe simulés.
import { beforeEach, describe, expect, it, vi } from "vitest";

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
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc } from "./helpers";

process.env.RESEND_API_KEY = "re_test";

const db = () => getAdminFirestore();
let n = 0;
const uniqueEmail = (p: string) => `${p}-qa-${++n}@test.dev`;

const FR = "FR7630006000011234567890189";
const DE = "DE89370400440532013000";
const GB = "GB82WEST12345698765432";
const CH = "CH9300762011623852957";
const MC = "MC5811222000010123456789030";
const NO = "NO9386011117947";
const HOLDER = "Jean Dupont";
const BIC = "AGRIFRPP";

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

interface Actor { uid: string; email: string }
async function mkDriver(label: string, over: Record<string, unknown> = {}): Promise<Actor> {
  const u = await createAuthUser(uniqueEmail(label));
  await seedUserDoc(u.uid, { email: u.email, isAdmin: false, role: "driver" });
  await db().collection("drivers").doc(u.uid).set({
    uid: u.uid, email: u.email, firstName: "Paul", status: "active", availability: "offline", documents: {},
    bank: { iban: "", bic: "", accountHolder: "" }, ...over,
  });
  return { uid: u.uid, email: u.email };
}
async function mkAdmin(): Promise<Actor> {
  const u = await createAuthUser(uniqueEmail("admin"));
  await seedUserDoc(u.uid, { email: u.email, isAdmin: true });
  return { uid: u.uid, email: u.email };
}
const post = async (a: Actor, body: Record<string, unknown>, secondsAgo = 20) =>
  bankRoute(jsonRequest("/api/driver/bank", { token: await forgeToken(a.uid, secondsAgo), body }));
const body = (iban: string, extra: Record<string, unknown> = {}) => ({ iban, bic: BIC, accountHolder: HOLDER, ...extra });
const driverDoc = async (uid: string) => (await db().collection("drivers").doc(uid).get()).data()!;
const audits = async (action?: string) =>
  (await db().collection("auditLogs").get()).docs.map((d) => d.data()).filter((a) => !action || a.action === action);

beforeEach(async () => {
  await resetEmulators();
  sendMock.mockReset();
  sendMock.mockResolvedValue({ data: { id: "email_test" }, error: null });
});

describe("QA : concurrence", () => {
  it("deux envois identiques simultanés (première saisie) : un seul changement, un seul journal, un seul e-mail", async () => {
    const d = await mkDriver("same");
    const token = await forgeToken(d.uid, 20);
    const call = () => bankRoute(jsonRequest("/api/driver/bank", { token, body: body(FR) }));
    const res = await Promise.all([call(), call()]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    const json = await Promise.all(res.map((r) => r.json()));
    expect(json.filter((j) => j.changed === true)).toHaveLength(1);
    expect(json.filter((j) => j.changed === false)).toHaveLength(1);
    expect(await audits("driver.bank.update")).toHaveLength(1);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect((await driverDoc(d.uid)).bankChangeQuota.count).toBe(1);
  });

  it("deux changements différents simultanés (connexion récente) : quota = journal = e-mails, ou un 401/429/5xx sans effet ; jamais d'écart", async () => {
    const d = await mkDriver("two", { bank: { iban: DE, bic: "", accountHolder: HOLDER } });
    const [a, b] = await Promise.all([post(d, body(FR), 60), post(d, body(GB), 60)]);
    const statuses = [a.status, b.status];
    expect(statuses.every((s) => s === 200)).toBe(true);
    const changed = (await Promise.all([a.json(), b.json()])).filter((j) => j.changed).length;
    expect(changed).toBe(2);
    const fiche = await driverDoc(d.uid);
    expect(fiche.bankChangeQuota.count).toBe(2);
    expect(await audits("driver.bank.update")).toHaveLength(2);
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect([FR, GB]).toContain(fiche.bank.iban);
  });

  it("six changements différents simultanés : au plus 3 effectifs ; journal = quota = e-mails ; les autres en 429 (ou conflit sans effet)", async () => {
    const d = await mkDriver("burst", { bank: { iban: DE, bic: "", accountHolder: HOLDER } });
    const ibans = [FR, GB, CH, MC, NO, "IT60X0542811101000000123456"];
    const res = await Promise.all(ibans.map((i) => post(d, body(i), 60)));
    const ok = res.filter((r) => r.status === 200).length;
    const limited = res.filter((r) => r.status === 429).length;
    const other = res.filter((r) => ![200, 429].includes(r.status)).map((r) => r.status);
    expect(other).toEqual([]);
    expect(ok).toBe(3);
    expect(limited).toBe(3);
    const fiche = await driverDoc(d.uid);
    expect(fiche.bankChangeQuota.count).toBe(3);
    expect(await audits("driver.bank.update")).toHaveLength(3);
    expect(sendMock).toHaveBeenCalledTimes(3);
    expect(ibans).toContain(fiche.bank.iban);
  });
});

describe("QA : normalisation côté route", () => {
  it("minuscules et espaces ASCII : stocké normalisé, journal masqué", async () => {
    const d = await mkDriver("norm");
    const res = await post(d, body("fr76 3000 6000 0112 3456 7890 189", { bic: " agri frpp " }));
    expect(res.status).toBe(200);
    expect((await driverDoc(d.uid)).bank).toMatchObject({ iban: FR, bic: BIC });
  });

  it("espaces insécables acceptés (copier-coller) ; tabulation et Unicode refusés : 400 INVALID_IBAN, rien écrit ni journalisé ni compté", async () => {
    const d = await mkDriver("nbsp");
    for (const sep of ["\t", "\u200B", "\u3000"]) {
      const res = await post(d, body(`FR76${sep}3000${sep}6000${sep}0112${sep}3456${sep}7890${sep}189`));
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe("INVALID_IBAN");
    }
    expect((await driverDoc(d.uid)).bank.iban).toBe("");
    expect((await driverDoc(d.uid)).bankChangeQuota).toBeUndefined();
    expect(await audits()).toHaveLength(0);
    const ok = await mkDriver("nbspok");
    expect((await post(ok, body(`FR76\u00A03000\u202F6000\u20090112 3456 7890 189`))).status).toBe(200);
    expect((await driverDoc(ok.uid)).bank.iban).toBe(FR);
  });

  it("pays SEPA de longueur fausse : 400 INVALID_IBAN ; titulaire emoji ou RTL : 400 INVALID_HOLDER ; rien d'écrit", async () => {
    const d = await mkDriver("bad");
    const r1 = await post(d, body(FR.slice(0, -1)));
    expect(r1.status).toBe(400);
    expect((await r1.json()).code).toBe("INVALID_IBAN");
    for (const holder of ["Jean 😀", "\u202Etnopud naeJ", "Jean\u200DDupont"]) {
      const r = await post(d, body(FR, { accountHolder: holder }));
      expect(r.status).toBe(400);
      expect((await r.json()).code).toBe("INVALID_HOLDER");
    }
    expect((await driverDoc(d.uid)).bank.iban).toBe("");
    expect(await audits()).toHaveLength(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("titulaire arabe accepté et stocké tel quel", async () => {
    const d = await mkDriver("ar");
    const res = await post(d, body(FR, { accountHolder: "محمد علي" }));
    expect(res.status).toBe(200);
    expect((await driverDoc(d.uid)).bank.accountHolder).toBe("محمد علي");
  });
});

describe("QA : uid hostiles dans les routes admin", () => {
  const HOSTILE = ["a/b", "..", "../x", "a/../b", "%2e%2e", "%2F", "", " ", "x".repeat(129), "__proto__x__", "__abc__", "a b", "a.b", "é", "a\u0000b"];

  it("GET, POST et historique : 400 INVALID_UID (jamais d'écriture, ni lecture, ni entrée de journal)", async () => {
    const admin = await mkAdmin();
    const token = await forgeToken(admin.uid, 10);
    for (const uid of HOSTILE) {
      const p = { params: { uid } };
      const g = await adminGet(jsonRequest(`/api/admin/drivers/x/bank`, { method: "GET", token }), p);
      const h = await adminHistory(jsonRequest(`/api/admin/drivers/x/bank/history`, { method: "GET", token }), p);
      const w = await adminPost(jsonRequest(`/api/admin/drivers/x/bank`, { token, body: { ...body(FR), reason: "test" } }), p);
      expect([g.status, h.status, w.status], JSON.stringify(uid)).toEqual([400, 400, 400]);
      expect((await g.json()).code).toBe("INVALID_UID");
    }
    expect(await audits()).toHaveLength(0);
    expect((await db().collection("drivers").get()).size).toBe(0);
  });

  it("le contrôle d'admin passe avant l'uid : un non-admin avec uid hostile reçoit 403, pas 400", async () => {
    const d = await mkDriver("intruder");
    const token = await forgeToken(d.uid, 10);
    const res = await adminGet(jsonRequest(`/api/admin/drivers/x/bank`, { method: "GET", token }), { params: { uid: "a/b" } });
    expect(res.status).toBe(403);
  });
});

describe("QA : confidentialité du journal, de l'historique et de la réponse", () => {
  const clearParts = ["30006000011234567890189", "370400440532013000", "WEST12345698765432", HOLDER, BIC, "Dupont", "AGRIFRPP", FR, DE, GB];

  it("après changements chauffeur et admin : aucune entrée auditLogs ne contient IBAN complet, BIC ni titulaire ; historique non plus ; clés du journal en liste blanche", async () => {
    const d = await mkDriver("log");
    const admin = await mkAdmin();
    expect((await post(d, body(FR), 20)).status).toBe(200);
    expect((await post(d, body(GB, { accountHolder: "Marie Curie", bic: "WESTGB22" }), 60)).status).toBe(200);
    const adminToken = await forgeToken(admin.uid, 10);
    const w = await adminPost(
      jsonRequest(`/api/admin/drivers/x/bank`, { token: adminToken, body: { ...body(DE, { accountHolder: "Albert Einstein" }), reason: "Demande du chauffeur" } }),
      { params: { uid: d.uid } }
    );
    expect(w.status).toBe(200);
    const read = await adminGet(jsonRequest(`/api/admin/drivers/x/bank`, { method: "GET", token: adminToken }), { params: { uid: d.uid } });
    expect(read.status).toBe(200);

    const logs = await audits();
    expect(logs.length).toBeGreaterThanOrEqual(4);
    const dump = JSON.stringify(logs);
    for (const s of [...clearParts, "Marie", "Curie", "Einstein", "WESTGB22", "COBADEFF", "iban\"", "accountHolder", "\"bic\""]) {
      expect(dump, s).not.toContain(s);
    }
    for (const l of logs) {
      expect(Object.keys(l).sort()).toEqual(["action", "actorRole", "actorUid", "at", "details", "targetUid"]);
      if (l.action === "driver.bank.update") {
        expect(Object.keys(l.details).sort().filter((k) => !["reason", "ibanSharedWithOtherDriver"].includes(k))).toEqual(
          ["bicChanged", "firstEntry", "from", "holderChanged", "to"]
        );
      }
    }

    const hist = await adminHistory(jsonRequest(`/api/admin/drivers/x/bank/history`, { method: "GET", token: adminToken }), { params: { uid: d.uid } });
    const histText = await hist.text();
    expect(hist.status).toBe(200);
    for (const s of [...clearParts, "Marie", "Curie", "Einstein", "WESTGB22"]) expect(histText, s).not.toContain(s);
  });

  it("réponse POST chauffeur : jamais l'IBAN complet ni de partie compte ; l'e-mail ne contient que les 4 derniers", async () => {
    const d = await mkDriver("resp");
    const res = await post(d, body(FR));
    const text = await res.text();
    for (const s of [FR, "30006000011234567890189", "3000600001", "1234567890"]) expect(text).not.toContain(s);
    const mail = JSON.stringify(sendMock.mock.calls);
    for (const s of ["3000600001", "1234567890", FR, HOLDER, BIC]) expect(mail, s).not.toContain(s);
    expect(mail).toContain("0189");
  });

  it("échec Resend : le journal notify_failed est vide de donnée et la console ne reçoit ni IBAN, ni BIC, ni titulaire", async () => {
    sendMock.mockRejectedValue(new Error(`boom ${FR} ${HOLDER}`));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const d = await mkDriver("fail");
    const res = await post(d, body(FR));
    expect((await res.json()).notified).toBe(false);
    const [nf] = await audits("driver.bank.notify_failed");
    expect(nf.details).toEqual({});
    const logged = JSON.stringify(spy.mock.calls);
    spy.mockRestore();
    for (const s of ["3000600001", HOLDER, BIC, "boom"]) expect(logged, s).not.toContain(s);
  });
});
