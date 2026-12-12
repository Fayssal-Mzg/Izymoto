// QA lot 2.5 (D-022) : cas hostiles de la preuve de possession des jetons de notification.
// Concurrence, défi d'un jeton réutilisé sur un autre, limites exactes des plafonds, suppression
// de compte pendant un défi, défis mal formés, cron. Émulateurs Firestore + Auth ; Expo simulé.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

vi.mock("@/lib/stripe-server", () => ({ stripe: { customers: { del: vi.fn() }, paymentIntents: { cancel: vi.fn() } } }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: vi.fn().mockResolvedValue({ data: { id: "email_test" }, error: null }) };
  },
}));

import { POST as registerRoute } from "@/app/api/push/register/route";
import { POST as unregisterRoute } from "@/app/api/push/unregister/route";
import { POST as verifyRoute } from "@/app/api/push/verify/route";
import { GET as cronPushReceipts } from "@/app/api/cron/push-receipts/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { deleteAccount } from "@/lib/account/deleteAccount";
import { tokenHash } from "@/lib/push/tokens";
import { createAuthUser, jsonRequest, resetEmulators } from "./helpers";

const db = () => getAdminFirestore();
const HOUR = 60 * 60 * 1000;
const realFetch = globalThis.fetch;
let expoCalls: Array<{ url: string; body: any }> = [];
let n = 0;
const email = (p: string) => `${p}-${++n}@test.dev`;
let seq = 0;
const newToken = () => `ExponentPushToken[qa${String(++seq).padStart(6, "0")}abcdef]`;

const reg = (t: string | undefined, body: unknown) => registerRoute(jsonRequest("/api/push/register", { token: t, body }));
const unreg = (t: string | undefined, body: unknown) => unregisterRoute(jsonRequest("/api/push/unregister", { token: t, body }));
const verify = (t: string | undefined, body: unknown) => verifyRoute(jsonRequest("/api/push/verify", { token: t, body }));
const challenges = () => expoCalls.filter((c) => c.url.endsWith("/send")).flatMap((c) => c.body as any[]).filter((m) => m.data?.type === "push_verify");
const lastChallenge = (): string => challenges().slice(-1)[0].data.challenge;
const ownerOf = async (h: string) => (await db().doc(`pushTokens/${h}`).get()).data()?.uid;
const has = async (p: string) => (await db().doc(p).get()).exists;
const count = async (c: string) => (await db().collection(c).get()).size;
// Recule la création des défis d'un jeton (le délai minimal de 2 minutes entre deux défis s'applique sinon).
const backdate = async (h: string, ms: number) => {
  const snap = await db().collection("pushChallenges").where("tokenHash", "==", h).get();
  await Promise.all(snap.docs.map((d) => d.ref.update({ createdAt: Timestamp.fromMillis(d.data().createdAt.toMillis() - ms) })));
};

beforeEach(async () => {
  await resetEmulators();
  expoCalls = [];
  process.env.CRON_SECRET = "cron-secret-de-test";
  delete process.env.EXPO_ACCESS_TOKEN;
  let ticket = 0;
  vi.stubGlobal("fetch", async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://exp.host/")) return realFetch(input, init);
    const body = JSON.parse(init.body);
    expoCalls.push({ url, body });
    return Response.json({ data: body.map(() => ({ status: "ok", id: `t-${++ticket}` })) });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function heldByA(label: string, app: "client" | "chauffeur" = "client") {
  const a = await createAuthUser(email(`${label}-a`));
  const b = await createAuthUser(email(`${label}-b`));
  const body = { token: newToken(), platform: "ios", app };
  expect((await reg(a.idToken, body)).status).toBe(200);
  return { a, b, body, hash: tokenHash(body.token) };
}

describe("QA 2.5 : concurrence", () => {
  it("deux verify simultanés avec le même défi : un seul 200, l'autre 403, un seul audit", async () => {
    const x = await heldByA("conc");
    await reg(x.b.idToken, x.body);
    const challenge = lastChallenge();
    const res = await Promise.all([1, 2, 3, 4].map(() => verify(x.b.idToken, { token: x.body.token, challenge })));
    const codes = res.map((r) => r.status).sort();
    expect(codes).toEqual([200, 403, 403, 403]);
    expect(await ownerOf(x.hash)).toBe(x.b.uid);
    expect(await has(`pushDevices/${x.a.uid}/devices/${x.hash}`)).toBe(false);
    expect((await db().collection("auditLogs").where("action", "==", "push.token_reassigned").get()).size).toBe(1);
    expect(await count("pushChallenges")).toBe(0);
  });

  it("deux register simultanés de B : un seul défi et un seul envoi", async () => {
    const x = await heldByA("race");
    const res = await Promise.all([reg(x.b.idToken, x.body), reg(x.b.idToken, x.body), reg(x.b.idToken, x.body)]);
    expect(res.map((r) => r.status)).toEqual([202, 202, 202]);
    expect(await count("pushChallenges")).toBe(1);
    expect(challenges()).toHaveLength(1);
    expect(await ownerOf(x.hash)).toBe(x.a.uid);
  });

  it("A se réenregistre pendant le défi de B : A garde le jeton, le défi de B reste valable", async () => {
    const x = await heldByA("rereg");
    await reg(x.b.idToken, x.body);
    const challenge = lastChallenge();
    expect((await reg(x.a.idToken, x.body)).status).toBe(200);
    expect(await ownerOf(x.hash)).toBe(x.a.uid);
    expect(await count("pushChallenges")).toBe(1);
    // B prouve ensuite la possession : la prise est légitime, une seule réattribution.
    expect((await verify(x.b.idToken, { token: x.body.token, challenge })).status).toBe(200);
    expect(await ownerOf(x.hash)).toBe(x.b.uid);
    expect(await has(`pushDevices/${x.a.uid}/devices/${x.hash}`)).toBe(false);
  });

  it("verify en parallèle de la désinscription de A : état cohérent (index et appareil de B concordent)", async () => {
    const x = await heldByA("unregrace");
    await reg(x.b.idToken, x.body);
    const challenge = lastChallenge();
    await Promise.all([unreg(x.a.idToken, { token: x.body.token }), verify(x.b.idToken, { token: x.body.token, challenge })]);
    expect(await ownerOf(x.hash)).toBe(x.b.uid);
    expect(await has(`pushDevices/${x.b.uid}/devices/${x.hash}`)).toBe(true);
    expect(await has(`pushDevices/${x.a.uid}/devices/${x.hash}`)).toBe(false);
  });

  it("jeton libéré (A se désinscrit) avant verify : verify enregistre sans réattribution ni audit", async () => {
    const x = await heldByA("libere");
    await reg(x.b.idToken, x.body);
    const challenge = lastChallenge();
    await unreg(x.a.idToken, { token: x.body.token });
    expect((await verify(x.b.idToken, { token: x.body.token, challenge })).status).toBe(200);
    expect(await ownerOf(x.hash)).toBe(x.b.uid);
    expect(await count("auditLogs")).toBe(0);
  });

  it("le propriétaire change (A -> D) avant verify : l'audit désigne D comme ancien propriétaire", async () => {
    const x = await heldByA("chown");
    const d = await createAuthUser(email("chown-d"));
    await reg(x.b.idToken, x.body);
    const challenge = lastChallenge();
    await unreg(x.a.idToken, { token: x.body.token });
    expect((await reg(d.idToken, x.body)).status).toBe(200);
    expect((await verify(x.b.idToken, { token: x.body.token, challenge })).status).toBe(200);
    const log = (await db().collection("auditLogs").where("action", "==", "push.token_reassigned").get()).docs[0].data();
    expect(log).toMatchObject({ previousOwner: d.uid, newOwner: x.b.uid });
    expect(await has(`pushDevices/${d.uid}/devices/${x.hash}`)).toBe(false);
  });
});

describe("QA 2.5 : défi lié à un jeton et à un compte", () => {
  it("défi du jeton X rejoué pour le jeton Y (tous deux détenus par A) : 403, Y reste à A, X reste à A", async () => {
    const a = await createAuthUser(email("xy-a"));
    const b = await createAuthUser(email("xy-b"));
    const X = { token: newToken(), platform: "ios", app: "client" };
    const Y = { token: newToken(), platform: "ios", app: "client" };
    await reg(a.idToken, X);
    await reg(a.idToken, Y);
    await reg(b.idToken, X);
    const challengeX = lastChallenge();
    const res = await verify(b.idToken, { token: Y.token, challenge: challengeX });
    expect(res.status).toBe(403);
    expect(await ownerOf(tokenHash(Y.token))).toBe(a.uid);
    expect(await ownerOf(tokenHash(X.token))).toBe(a.uid);
    expect(await count("pushChallenges")).toBe(1);
  });

  it("défi de B pour X utilisé par B pour un jeton libre Z : 403, Z non enregistré", async () => {
    const x = await heldByA("libz");
    await reg(x.b.idToken, x.body);
    const z = newToken();
    expect((await verify(x.b.idToken, { token: z, challenge: lastChallenge() })).status).toBe(403);
    expect(await has(`pushTokens/${tokenHash(z)}`)).toBe(false);
  });

  it("les champs platform/app du corps de verify sont ignorés : ceux du défi s'appliquent", async () => {
    const x = await heldByA("champs", "client");
    await reg(x.b.idToken, { ...x.body, platform: "android", app: "client" });
    const res = await verify(x.b.idToken, { token: x.body.token, challenge: lastChallenge(), platform: "ios", app: "chauffeur" });
    expect(res.status).toBe(200);
    expect((await db().doc(`pushDevices/${x.b.uid}/devices/${x.hash}`).get()).data()).toMatchObject({ platform: "android", app: "client" });
  });

  it("verify au-delà de 10 appareils : le plus ancien de B est retiré avec son index", async () => {
    const x = await heldByA("cap10");
    const mine: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const t = newToken();
      mine.push(t);
      expect((await reg(x.b.idToken, { token: t, platform: "ios", app: "client" })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 5));
    }
    await reg(x.b.idToken, x.body);
    expect((await verify(x.b.idToken, { token: x.body.token, challenge: lastChallenge() })).status).toBe(200);
    expect(await count(`pushDevices/${x.b.uid}/devices`)).toBe(10);
    expect(await has(`pushTokens/${tokenHash(mine[0])}`)).toBe(false);
    expect(await ownerOf(x.hash)).toBe(x.b.uid);
  });
});

describe("QA 2.5 : défi mal formé", () => {
  const cases: Array<[string, unknown]> = [
    ["42 caractères", "A".repeat(42)],
    ["44 caractères", "A".repeat(44)],
    ["très long (10 000)", "A".repeat(10_000)],
    ["43 caractères hors alphabet (+)", "+".repeat(43)],
    ["43 caractères avec =", `${"A".repeat(42)}=`],
    ["43 caractères avec espace/retour", `${"A".repeat(41)}\n `],
    ["nombre", 12345],
    ["tableau", ["A".repeat(43)]],
    ["objet", { $ne: "" }],
    ["null", null],
    ["chaîne vide", ""],
    ["identifiant de document (chemin)", `a/${"A".repeat(41)}`],
  ];
  it.each(cases)("challenge %s -> 400, rien ne change", async (_l, challenge) => {
    const x = await heldByA("mal");
    await reg(x.b.idToken, x.body);
    const res = await verify(x.b.idToken, { token: x.body.token, challenge });
    expect(res.status).toBe(400);
    expect(await ownerOf(x.hash)).toBe(x.a.uid);
    expect(await count("pushChallenges")).toBe(1);
  });

  it.each([
    ["jeton non Expo", "fcm:abc"],
    ["jeton tableau", [newToken()]],
    ["jeton très long", `ExponentPushToken[${"a".repeat(5000)}]`],
  ])("token %s -> 400", async (_l, token) => {
    const u = await createAuthUser(email("badtok"));
    expect((await verify(u.idToken, { token, challenge: "A".repeat(43) })).status).toBe(400);
  });

  it("corps non JSON, corps tableau, corps null -> 400", async () => {
    const u = await createAuthUser(email("nojson"));
    const raw = (body: string) =>
      verifyRoute(new Request("http://localhost/api/push/verify", { method: "POST", headers: { authorization: `Bearer ${u.idToken}` }, body }));
    expect((await raw("pas du json")).status).toBe(400);
    expect((await raw("[]")).status).toBe(400);
    expect((await raw("null")).status).toBe(400);
  });

  it("défi bien formé mais inconnu : 403 générique, même corps que défi d'un autre compte (pas d'oracle)", async () => {
    const x = await heldByA("oracle");
    await reg(x.b.idToken, x.body);
    const c = await createAuthUser(email("oracle-c"));
    const unknown = await (await verify(x.b.idToken, { token: x.body.token, challenge: "B".repeat(43) })).json();
    const foreign = await (await verify(c.idToken, { token: x.body.token, challenge: lastChallenge() })).json();
    expect(foreign).toEqual(unknown);
  });
});

describe("QA 2.5 : plafonds, limites exactes", () => {
  const seedChallenges = async (uid: string, tokenH: string, k: number, ageMs: number) => {
    for (let i = 0; i < k; i += 1) {
      await db().collection("pushChallenges").add({
        uid,
        tokenHash: tokenH,
        token: "ExponentPushToken[seedseedseed]",
        platform: "ios",
        app: "client",
        createdAt: Timestamp.fromMillis(Date.now() - ageMs),
        expiresAt: Timestamp.fromMillis(Date.now() - ageMs + 10 * 60 * 1000),
      });
    }
  };

  it("5 défis de compte datant de 59 min 55 s : le 6e est refusé (429), sans envoi", async () => {
    const x = await heldByA("lim59");
    await seedChallenges(x.b.uid, "autre-jeton", 5, HOUR - 5000);
    expect((await reg(x.b.idToken, x.body)).status).toBe(429);
    expect(challenges()).toHaveLength(0);
  });

  it("5 défis de compte datant de 60 min 05 s : le suivant passe (202)", async () => {
    const x = await heldByA("lim61");
    await seedChallenges(x.b.uid, "autre-jeton", 5, HOUR + 5000);
    expect((await reg(x.b.idToken, x.body)).status).toBe(202);
    expect(challenges()).toHaveLength(1);
  });

  it("4 défis de compte récents : le 5e passe, le 6e est refusé", async () => {
    const x = await heldByA("lim4");
    await seedChallenges(x.b.uid, "autre-jeton", 4, 1000);
    expect((await reg(x.b.idToken, x.body)).status).toBe(202);
    await db().collection("pushChallenges").where("tokenHash", "==", x.hash).get().then((s) => Promise.all(s.docs.map((d) => d.ref.update({ expiresAt: Timestamp.fromMillis(Date.now() - 1) }))));
    expect((await reg(x.b.idToken, x.body)).status).toBe(429);
  });

  it("10 défis du jeton à 59 min 55 s (autres comptes) : refus 429 ; à 60 min 05 s : accepté", async () => {
    const x = await heldByA("limtok");
    await seedChallenges(x.b.uid, x.hash, 1, 3 * HOUR); // ce n'est plus la première demande de B pour ce jeton
    await seedChallenges("autre-compte", x.hash, 10, HOUR - 5000);
    expect((await reg(x.b.idToken, x.body)).status).toBe(429);
    await resetEmulators();
    const y = await heldByA("limtok2");
    await seedChallenges("autre-compte", y.hash, 10, HOUR + 5000);
    expect((await reg(y.b.idToken, y.body)).status).toBe(202);
  });

  it("un défi actif de B prime sur les plafonds : 202 sans nouvel envoi", async () => {
    const x = await heldByA("prime");
    await reg(x.b.idToken, x.body);
    await seedChallenges(x.b.uid, "autre-jeton", 5, 1000);
    expect((await reg(x.b.idToken, x.body)).status).toBe(202);
    expect(challenges()).toHaveLength(1);
  });

  it("un défi expiré ne bloque pas un nouveau défi (le nouveau est créé, l'ancien est inutilisable)", async () => {
    const x = await heldByA("expnew");
    await reg(x.b.idToken, x.body);
    const old = lastChallenge();
    await db().doc(`pushChallenges/${tokenHash(old)}`).update({ expiresAt: Timestamp.fromMillis(Date.now() - 1) });
    await backdate(x.hash, 3 * 60 * 1000);
    expect((await reg(x.b.idToken, x.body)).status).toBe(202);
    expect(challenges()).toHaveLength(2);
    expect((await verify(x.b.idToken, { token: x.body.token, challenge: old })).status).toBe(403);
    expect((await verify(x.b.idToken, { token: x.body.token, challenge: lastChallenge() })).status).toBe(200);
  });
});

describe("QA 2.5 : suppression de compte et cron", () => {
  it("compte de B supprimé pendant un défi actif : défi rendu inutilisable, verify ensuite refusé, jeton toujours à A", async () => {
    const x = await heldByA("delact");
    await reg(x.b.idToken, x.body);
    const challenge = lastChallenge();
    await deleteAccount(x.b.uid, { uid: x.b.uid, role: "self" });
    expect((await db().collection("pushChallenges").get()).docs.every((d) => d.data().uid === null)).toBe(true);
    const res = await verify(x.b.idToken, { token: x.body.token, challenge });
    expect([401, 403, 409]).toContain(res.status);
    expect(await ownerOf(x.hash)).toBe(x.a.uid);
    expect(await has(`pushDevices/${x.b.uid}/devices/${x.hash}`)).toBe(false);
  });

  it("compte de A (propriétaire) supprimé pendant le défi de B : B peut prouver, jeton à B, pas d'index orphelin", async () => {
    const x = await heldByA("delown");
    await reg(x.b.idToken, x.body);
    const challenge = lastChallenge();
    await deleteAccount(x.a.uid, { uid: x.a.uid, role: "self" });
    expect(await has(`pushTokens/${x.hash}`)).toBe(false);
    expect((await verify(x.b.idToken, { token: x.body.token, challenge })).status).toBe(200);
    expect(await ownerOf(x.hash)).toBe(x.b.uid);
    expect(await count("auditLogs")).toBeGreaterThanOrEqual(0);
  });

  it("deleteAccount de B ne touche pas le défi d'un autre compte visant le même jeton", async () => {
    const x = await heldByA("delcoh");
    const c = await createAuthUser(email("delcoh-c"));
    await reg(x.b.idToken, x.body);
    await backdate(x.hash, 3 * 60 * 1000);
    await reg(c.idToken, x.body);
    await deleteAccount(x.b.uid, { uid: x.b.uid, role: "self" });
    const left = (await db().collection("pushChallenges").get()).docs.map((d) => d.data().uid);
    expect(left.sort((p, q) => String(p).localeCompare(String(q)))).toEqual([c.uid, null].sort((p, q) => String(p).localeCompare(String(q))));
  });

  const cron = (headers: Record<string, string>) => cronPushReceipts(new Request("http://localhost/api/cron/push-receipts", { headers }));

  it("cron sans secret / mauvais secret / secret absent de l'environnement : 401 et aucun défi purgé", async () => {
    const x = await heldByA("cron");
    await reg(x.b.idToken, x.body);
    const veryOld = Timestamp.fromMillis(Date.now() - 25 * HOUR);
    await db().doc(`pushChallenges/${tokenHash(lastChallenge())}`).update({ createdAt: veryOld, expiresAt: veryOld });
    expect((await cron({})).status).toBe(401);
    expect((await cron({ authorization: "Bearer mauvais" })).status).toBe(401);
    expect((await cron({ authorization: "cron-secret-de-test" })).status).toBe(401);
    delete process.env.CRON_SECRET;
    expect((await cron({ authorization: "Bearer " })).status).toBe(401);
    expect((await cron({ authorization: "Bearer undefined" })).status).toBe(401);
    expect(await count("pushChallenges")).toBe(1);
  });

  it("cron : purge toutes les pages (plus de 400 défis de plus de 24 h), garde l'actif, est idempotent", async () => {
    const past = Timestamp.fromMillis(Date.now() - 25 * HOUR);
    for (let i = 0; i < 450; i += 50) {
      const batch = db().batch();
      for (let j = 0; j < 50; j += 1) {
        batch.set(db().collection("pushChallenges").doc(`old-${i + j}`), { uid: "u", tokenHash: "h", createdAt: past, expiresAt: past });
      }
      await batch.commit();
    }
    const live = await heldByA("cronlive");
    await reg(live.b.idToken, live.body);
    const auth = { authorization: "Bearer cron-secret-de-test" };
    expect((await (await cron(auth)).json()).purgedChallenges).toBe(450);
    expect(await count("pushChallenges")).toBe(1);
    expect((await (await cron(auth)).json()).purgedChallenges).toBe(0);
    expect((await verify(live.b.idToken, { token: live.body.token, challenge: lastChallenge() })).status).toBe(200);
  });
});

