// QA hostile du lot M4b2 (vérification du téléphone par SMS) : frontières exactes des plafonds, concurrence, horloge,
// identifiant d'appareil, pays, confirmation (autorisation expirée / d'un autre compte / rejeu), comparaison E.164 (D-003)
// et cohérence appli <-> serveur. Émulateurs Firestore + Auth ; aucun SMS réel.
import { beforeEach, describe, expect, it } from "vitest";
import { ALLOWED_COUNTRIES, allowedCountryOf } from "@/lib/phone/countries";
import { isE164, samePhone, toE164 } from "@/lib/phone/e164";
import { getAdminAuth, getAdminFirestore } from "@/lib/firebase/admin-server";
import {
  PHONE_SEND_LIMITS,
  PhoneError,
  authorizeSend,
  isPhoneVerifiedProfile,
  numberHash,
  pairKey,
  parseAuthorizeBody,
} from "@/lib/phone/verification";
import { POST as authorizeRoute } from "@/app/api/client/phone/authorize/route";
import { POST as confirmRoute } from "@/app/api/client/phone/confirm/route";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc, signInAgain } from "./helpers";
import { isPhoneVerified } from "../../mobile/apps/client/src/profile";
import { normalizePhone } from "../../mobile/apps/client/src/phone";

const db = () => getAdminFirestore();
const T0 = Date.UTC(2026, 11, 20, 10, 0, 0);
const H = 3_600_000;
const DAY = 24 * H;
const dev = (i: number | string) => `qa-device-${String(i).padStart(4, "0")}-aaaaaaaa`;
let n = 0;
const email = () => `phoneqa-${++n}@test.dev`;

beforeEach(async () => {
  await resetEmulators();
});

async function code(uid: string, phone: string, deviceId: string, now: number): Promise<string | null> {
  try {
    await authorizeSend(uid, { phoneNumber: phone, deviceId }, now);
    return null;
  } catch (e) {
    if (e instanceof PhoneError) return e.code;
    throw e;
  }
}
async function retryAfter(uid: string, phone: string, deviceId: string, now: number): Promise<number | undefined> {
  try {
    await authorizeSend(uid, { phoneNumber: phone, deviceId }, now);
  } catch (e) {
    if (e instanceof PhoneError) return e.retryAfterSeconds;
    throw e;
  }
  return undefined;
}

describe("plafonds : frontières exactes", () => {
  it("renvoi : 59,999 s refusé (Retry-After 1), 60,000 s accepté", async () => {
    expect(await code("u", "+33612345678", dev(1), T0)).toBeNull();
    expect(await retryAfter("u", "+33612345678", dev(1), T0 + 59_999)).toBe(1);
    expect(await code("u", "+33612345678", dev(1), T0 + 60_000)).toBeNull();
  });

  it("heure : le 1er envoi sort de la fenêtre à exactement 1 h (1 ms avant : refusé, Retry-After 1)", async () => {
    const num = "+33612345678";
    const times = [0, 61_000, 122_000];
    for (const [i, t] of times.entries()) expect(await code("a", num, dev(i), T0 + t)).toBeNull();
    expect(await retryAfter("a", num, dev(9), T0 + H - 1)).toBe(1);
    expect(await code("a", num, dev(9), T0 + H)).toBeNull();
  });

  it("jour : le plafond de 5/jour par numéro se lève à exactement 24 h", async () => {
    const num = "+33612345678";
    // 3 dans l'heure, puis 2 après l'heure : 5 envois dans la journée.
    const times = [0, 61_000, 122_000, H + 122_000, H + 183_000];
    for (const [i, t] of times.entries()) expect(await code("b", num, dev(i), T0 + t)).toBeNull();
    expect(await code("b", num, dev(9), T0 + H + 300_000)).toBe("number_daily_limit");
    expect(await code("b", num, dev(9), T0 + DAY - 1)).toBe("number_daily_limit");
    expect(await code("b", num, dev(9), T0 + DAY)).toBeNull();
  });

  it("appareil : 5/jour, levé à 24 h exactement après le 1er envoi", async () => {
    for (let i = 0; i < 5; i += 1) expect(await code(`c${i}`, `+3361234560${i}`, dev("same"), T0 + i * 1000)).toBeNull();
    expect(await code("c9", "+33699999999", dev("same"), T0 + DAY - 1)).toBe("device_daily_limit");
    expect(await code("c9", "+33699999999", dev("same"), T0 + DAY)).toBeNull();
  });

  it("compte : 5/jour, levé à 24 h exactement après le 1er envoi", async () => {
    for (let i = 0; i < 5; i += 1) expect(await code("acct", `+3361234560${i}`, dev(i), T0 + i * 1000)).toBeNull();
    expect(await code("acct", "+33699999999", dev(50), T0 + DAY - 1)).toBe("account_daily_limit");
    expect(await code("acct", "+33699999999", dev(50), T0 + DAY)).toBeNull();
  });

  it("autre compte, même numéro : plafond PAR COUPLE compte+numéro (un tiers ne peut pas bloquer le porteur du numéro)", async () => {
    const num = "+33612345678";
    expect(await code("acc1", num, dev(1), T0)).toBeNull();
    // Un autre compte n'est pas gêné par l'envoi du premier : pas de délai de renvoi ni de plafond partagé.
    expect(await code("acc2", num, dev(2), T0 + 1000)).toBeNull();
    expect(await code("acc3", num, dev(3), T0 + 2000)).toBeNull();
    expect(await code("acc4", num, dev(4), T0 + 3000)).toBeNull();
    // Mais le même compte reste limité sur ce numéro.
    expect(await code("acc1", num, dev(5), T0 + 4000)).toBe("resend_too_soon");
  });

  it("le même numéro écrit différemment n'existe pas côté serveur : seul l'E.164 strict passe (pas de double compteur)", () => {
    for (const bad of ["+33 6 12 34 56 78", "0033612345678", "0612345678", "+33612345678\n", " +33612345678", "+33612345678 "]) {
      expect(() => parseAuthorizeBody({ phoneNumber: bad, deviceId: dev(1) })).toThrow(PhoneError);
    }
  });
});

describe("plafonds : concurrence", () => {
  it("10 demandes simultanées, même compte et même numéro : une seule autorisée, aucune erreur 500", async () => {
    const res = await Promise.allSettled(Array.from({ length: 10 }, () => authorizeSend("race", { phoneNumber: "+33612345678", deviceId: dev(1) }, T0)));
    const ok = res.filter((r) => r.status === "fulfilled").length;
    const refused = res.filter((r) => r.status === "rejected" && r.reason instanceof PhoneError && r.reason.code === "resend_too_soon").length;
    const other = res.filter((r) => r.status === "rejected" && !(r.reason instanceof PhoneError));
    expect(other.map((r) => (r as PromiseRejectedResult).reason?.message)).toEqual([]);
    expect(ok).toBe(1);
    expect(refused).toBe(9);
    const snap = await db().collection(PHONE_SEND_LIMITS).doc(`p_${pairKey("race", "+33612345678")}`).get();
    expect(snap.get("sends")).toHaveLength(1);
  });

  it("12 numéros distincts, même appareil, comptes distincts, simultanés : jamais plus de 5 autorisés", async () => {
    const res = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => authorizeSend(`p${i}`, { phoneNumber: `+336123456${String(i).padStart(2, "0")}`, deviceId: dev("shared") }, T0)));
    const other = res.filter((r) => r.status === "rejected" && !(r.reason instanceof PhoneError));
    expect(other.map((r) => (r as PromiseRejectedResult).reason?.message)).toEqual([]);
    expect(res.filter((r) => r.status === "fulfilled").length).toBe(5);
  });

  it("12 numéros distincts, même compte, simultanés : jamais plus de 5 autorisés", async () => {
    const res = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => authorizeSend("solo", { phoneNumber: `+336123457${String(i).padStart(2, "0")}`, deviceId: dev(i) }, T0)));
    const other = res.filter((r) => r.status === "rejected" && !(r.reason instanceof PhoneError));
    expect(other.map((r) => (r as PromiseRejectedResult).reason?.message)).toEqual([]);
    expect(res.filter((r) => r.status === "fulfilled").length).toBe(5);
  });
});

describe("plafonds : horloge", () => {
  it("horloge qui recule (envoi daté du futur) : pas de contournement du délai de renvoi", async () => {
    expect(await code("u", "+33612345678", dev(1), T0)).toBeNull();
    expect(await code("u", "+33612345678", dev(1), T0 - H)).toBe("resend_too_soon");
  });

  it("horloge qui avance de 25 h : tout est de nouveau possible, anciens envois purgés du document", async () => {
    expect(await code("u", "+33612345678", dev(1), T0)).toBeNull();
    expect(await code("u", "+33612345678", dev(1), T0 + 25 * H)).toBeNull();
    const snap = await db().collection(PHONE_SEND_LIMITS).doc(`p_${pairKey("u", "+33612345678")}`).get();
    expect(snap.get("sends")).toEqual([T0 + 25 * H]);
  });

  it("document de compteur corrompu (sends non tableau, éléments non numériques) : traité comme vide, pas d'exception", async () => {
    await db().collection(PHONE_SEND_LIMITS).doc(`p_${pairKey("u", "+33612345678")}`).set({ sends: "x" });
    await db().collection(PHONE_SEND_LIMITS).doc(`u_u`).set({ sends: [null, "a", {}], numbers: "zz" });
    expect(await code("u", "+33612345678", dev(1), T0)).toBeNull();
  });
});

describe("identifiant d'appareil", () => {
  const body = (deviceId: unknown) => ({ phoneNumber: "+33612345678", deviceId });
  it.each([
    ["absent", undefined],
    ["null", null],
    ["nombre", 1234567890123456],
    ["tableau", ["a".repeat(20)]],
    ["objet", { a: 1 }],
    ["15 caractères", "a".repeat(15)],
    ["65 caractères", "a".repeat(65)],
    ["énorme (1 Mo)", "a".repeat(1_000_000)],
    ["avec barre oblique (chemin Firestore)", "../../users/abc/aaaaaaaa"],
    ["avec espace", "aaaaaaaa aaaaaaaaaa"],
    ["unicode", "ééééééééééééééééé"],
    ["fin de ligne", `${"a".repeat(20)}\n`],
    ["chiffres pleine chasse", "１２３４５６７８９０１２３４５６７８"],
  ])("refusé : %s", (_name, value) => {
    expect(() => parseAuthorizeBody(body(value))).toThrow(PhoneError);
  });

  it.each([["16 caractères", "a".repeat(16)], ["64 caractères", "a".repeat(64)], ["tirets et soulignés", "ab-cd_ef-gh_ij-kl_01"]])("accepté : %s", (_n, value) => {
    expect(parseAuthorizeBody(body(value)).deviceId).toBe(value);
  });

  it("l'identifiant brut n'apparaît jamais dans un identifiant ou une valeur de document", async () => {
    const d = "RAWDEVICEID-1234567890";
    await code("u", "+33612345678", d, T0);
    const all = JSON.stringify((await db().collection(PHONE_SEND_LIMITS).get()).docs.map((x) => [x.id, x.data()]));
    expect(all).not.toContain(d);
  });
});

describe("pays : indicatifs limites et formats piégés", () => {
  it("aucun indicatif de la liste n'est préfixe d'un autre (le premier trouvé est le bon)", () => {
    for (const a of ALLOWED_COUNTRIES) for (const b of ALLOWED_COUNTRIES) if (a !== b) expect(b.dial.startsWith(a.dial)).toBe(false);
  });

  it("pas de doublon ISO ni d'indicatif", () => {
    expect(new Set(ALLOWED_COUNTRIES.map((c) => c.iso)).size).toBe(ALLOWED_COUNTRIES.length);
    expect(new Set(ALLOWED_COUNTRIES.map((c) => c.dial)).size).toBe(ALLOWED_COUNTRIES.length);
  });

  it("couvre exactement les 27 pays de l'UE + GB CH NO IS LI MC AD US AE SA QA KW BH OM MA (42 pays)", () => {
    expect(ALLOWED_COUNTRIES).toHaveLength(42);
  });

  it.each(["+262692123456", "+590690123456", "+594694123456", "+596696123456", "+687123456", "+689123456", "+508123456", "+681123456", "+262269123456"])(
    "DOM-TOM refusé : %s",
    (n) => expect(allowedCountryOf(n)).toBeNull()
  );

  it.each([
    "+7912345678", "+20123456789", "+90532123456", "+91987654321", "+86138001380", "+81312345678", "+55119123456", "+213550123456", "+216 20 123 456",
    "+21612345678", "+22012345678", "+37812345678", "+35012345678", "+3801234567", "+38212345678", "+38112345678", "+37512345678",
    "+3742123456", "+35512345678", "+38912345678", "+9961234567", "+97012345678", "+96212345678", "+96112345678", "+98123456789", "+972501234567",
  ])("hors liste refusé (Russie, Turquie, Israël, Maghreb sauf MA, Balkans…) : %s", (n) => expect(allowedCountryOf(n)).toBeNull());

  it("Pays voisins d'un indicatif autorisé : +2 1x (Tunisie/Algérie) refusés, +212 accepté", () => {
    expect(allowedCountryOf("+212612345678")).toBe("MA");
    expect(allowedCountryOf("+21261234567")).toBe("MA"); // 8 chiffres nationaux : longueur non vérifiée par pays (Firebase tranche)
  });

  it("+1 : États-Unis ET Canada/Caraïbes acceptés par l'indicatif seul (limite documentée D-034 / console Firebase)", () => {
    expect(allowedCountryOf("+14155552671")).toBe("US");
    expect(allowedCountryOf("+16135550123")).toBe("US"); // Ottawa
    expect(allowedCountryOf("+18765550123")).toBe("US"); // Jamaïque
  });

  it.each([
    "+٣٣٦١٢٣٤٥٦٧٨", // chiffres arabo-indiens
    "＋33612345678", // plus pleine chasse
    "+３３６１２３４５６７８", // chiffres pleine chasse
    "+33​612345678", // espace de largeur nulle
    "+33612345678\n",
    "+33 612345678",
    "+33-6-12-34-56-78",
    "++33612345678",
    "+-33612345678",
    "+033612345678",
    "+0",
    "+",
    "+1234567", // 7 chiffres
    "+1234567890123456", // 16 chiffres
    "tel:+33612345678",
    "+33612345678;ext=1",
    "+33612345678e1",
    "+0x33612345678",
  ])("format piégé refusé par le corps de requête : %j", (bad) => {
    expect(() => parseAuthorizeBody({ phoneNumber: bad, deviceId: dev(1) })).toThrow(PhoneError);
  });

  it("types non chaîne refusés", () => {
    for (const bad of [undefined, null, 33612345678, ["+33612345678"], { n: "+33612345678" }, true]) {
      expect(() => parseAuthorizeBody({ phoneNumber: bad, deviceId: dev(1) })).toThrow(PhoneError);
    }
    expect(() => parseAuthorizeBody(null)).toThrow(PhoneError);
    expect(() => parseAuthorizeBody("x")).toThrow(PhoneError);
    expect(() => parseAuthorizeBody([])).toThrow(PhoneError);
  });

  it("limites E.164 : 8 et 15 chiffres acceptés pour un pays de la liste sans forme imposée (+49)", () => {
    expect(parseAuthorizeBody({ phoneNumber: "+49123456", deviceId: dev(1) }).phoneNumber).toBe("+49123456"); // 8 chiffres
    expect(parseAuthorizeBody({ phoneNumber: "+49123456789012", deviceId: dev(1) }).phoneNumber).toBe("+49123456789012"); // 14
    expect(parseAuthorizeBody({ phoneNumber: "+491234567890123", deviceId: dev(1) }).phoneNumber).toBe("+491234567890123"); // 15
    expect(() => parseAuthorizeBody({ phoneNumber: "+4912345", deviceId: dev(1) })).toThrow(PhoneError); // 7 chiffres
    expect(() => parseAuthorizeBody({ phoneNumber: "+4912345678901234", deviceId: dev(1) })).toThrow(PhoneError); // 16 chiffres
  });

  it("un « 0 » de ligne nationale après +33 (« +33 06… ») est REFUSÉ par l'autorisation (E.164 strict, forme française)", () => {
    expect(() => parseAuthorizeBody({ phoneNumber: "+330612345678", deviceId: dev(1) })).toThrow(PhoneError);
    expect(() => parseAuthorizeBody({ phoneNumber: "+33123456", deviceId: dev(1) })).toThrow(PhoneError);
    expect(normalizePhone("+33 (0)6 12 34 56 78")).toBe("+33612345678");
  });
});

describe("D-003 : samePhone sur formats mixtes", () => {
  const same: [string, string][] = [
    ["06 12 34 56 78", "+33612345678"],
    ["0612345678", "0033612345678"],
    ["+33 6 12 34 56 78", "06.12.34.56.78"],
    ["+33 (0)6 12 34 56 78", "0612345678"],
    ["06-12-34-56-78", "+330612345678"],
    ["+44 7911 123456", "0044 7911 123456"],
    ["+447911123456", "+44 (7911) 123-456"],
    ["+41791234567", "0041791234567"],
  ];
  it.each(same)("même ligne : %s = %s", (a, b) => {
    expect(samePhone(a, b)).toBe(true);
    expect(samePhone(b, a)).toBe(true);
  });

  const diff: [string, string][] = [
    ["+33612345678", "+34612345678"], // FR et ES, mêmes 9 derniers chiffres
    ["+33612345678", "+212612345678"], // FR et MA
    ["+447911123456", "+33911123456"], // GB / FR : 9 derniers chiffres communs
    ["+33612345678", "+33612345679"],
    ["+14155552671", "+3355552671"],
    ["0612345678", "+34612345678"], // français national vs espagnol
    ["0033612345678", "+34612345678"],
    ["+33612345678", "+49612345678"],
  ];
  it.each(diff)("lignes différentes : %s != %s", (a, b) => {
    expect(samePhone(a, b)).toBe(false);
    expect(samePhone(b, a)).toBe(false);
  });

  it("jamais vrai avec un côté vide, absent ou non texte", () => {
    for (const v of ["", " ", null, undefined, 0, 33612345678, {}, [], "abc", "+", "00"]) {
      expect(samePhone(v, "+33612345678")).toBe(false);
      expect(samePhone("+33612345678", v)).toBe(false);
      expect(samePhone(v, v)).toBe(false);
    }
  });

  it("chaînes énormes ou unicode : pas d'exception, pas de faux positif", () => {
    expect(samePhone("9".repeat(1_000_000), "+33612345678")).toBe(false);
    expect(samePhone("+٣٣٦١٢٣٤٥٦٧٨", "+33612345678")).toBe(false);
  });

  it("repli (anciennes données sans indicatif) : un côté sans indicatif déductible se compare aux 9 derniers chiffres", () => {
    expect(samePhone("612345678", "+33612345678")).toBe(true); // ancien format : légitime
    expect(samePhone("33612345678", "+33612345678")).toBe(true);
  });

  // Faux positif du repli : un numéro SANS indicatif (non 0XXXXXXXXX) est rapproché de n'importe quel pays.
  it("repli : « 612345678 » (sans indicatif) est rapproché d'un numéro ESPAGNOL, à tort possible (D-003 : exclusion d'un chauffeur)", () => {
    expect(samePhone("612345678", "+34612345678")).toBe(true);
  });

  it("repli : un numéro français à 11 chiffres « 06123456789 » (saisie erronée) n'est rapproché de rien de plus que ses 9 derniers chiffres", () => {
    expect(samePhone("06123456789", "+33123456789")).toBe(true);
    expect(samePhone("06123456789", "+33612345678")).toBe(false);
  });

  it("toE164 : formes nationales non françaises ne sont pas devinées (sauf 0XXXXXXXXX -> +33)", () => {
    expect(toE164("07911123456")).toBeNull(); // GB national (11 chiffres)
    expect(toE164("612345678")).toBeNull();
    expect(toE164("0612345678")).toBe("+33612345678");
    expect(toE164("0033612345678")).toBe("+33612345678");
    expect(toE164("+0033612345678")).toBeNull();
    expect(toE164("0000")).toBeNull();
    expect(toE164("00")).toBeNull();
    expect(toE164("x".repeat(41))).toBeNull();
    expect(isE164("+33612345678")).toBe(true);
  });

  // « 0612345678 » est aussi un fixe de Rome (06 1234 5678) : l'ambiguïté 0XXXXXXXXX -> +33 est connue et documentée.
  it("ambiguïté connue : « 0612345678 » est lu comme français, jamais comme italien", () => {
    expect(samePhone("0612345678", "+39612345678")).toBe(false);
    expect(toE164("0612345678")).toBe("+33612345678");
  });
});

describe("cohérence appli <-> serveur (même E.164, même décision « vérifié »)", () => {
  const phones = ["0612345678", "06 12 34 56 78", "+33612345678", "+33 6 12 34 56 78", "+330612345678", "+33 (0)6 12 34 56 78", "0033612345678", "+447911123456", "+44 7911 123456",
    "+39 06 1234 5678", "+390612345678", "+41791234567", "+14155552671", "+212612345678", "", "abc", "+33812345678", "0812345678", "06123456789"];
  it.each(phones)("normalizePhone (appli) = toE164 (serveur) pour %j", (p) => {
    const client = normalizePhone(p);
    const server = toE164(p);
    // Seule divergence tolérée : la fiche chauffeur FR « 08… » refusée par l'appli seulement.
    if (/^(\+33|0033|0)[ ()0]*8/.test(p.replace(/\s/g, ""))) return;
    expect(client).toBe(server);
  });

  it.each([
    [{ phoneVerified: true, phoneVerifiedNumber: "+33612345678", phoneNumber: "0612345678" }],
    [{ phoneVerified: true, phoneVerifiedNumber: "+33612345678", phoneNumber: "+33 6 12 34 56 78" }],
    [{ phoneVerified: true, phoneVerifiedNumber: "+33612345678", phoneNumber: "+34612345678" }],
    [{ phoneVerified: true, phoneVerifiedNumber: "+447911123456", phoneNumber: "+44 7911 123456" }],
    [{ phoneVerified: "true", phoneVerifiedNumber: "+33612345678", phoneNumber: "+33612345678" }],
    [{ phoneVerified: true, phoneVerifiedNumber: "0612345678", phoneNumber: "+33612345678" }],
    [{ phoneVerified: true, phoneNumber: "+33612345678" }],
    [{ phoneVerified: false, phoneVerifiedNumber: "+33612345678", phoneNumber: "+33612345678" }],
    [{ phoneVerified: true, phoneVerifiedNumber: "+33612345678", phoneNumber: null }],
  ])("isPhoneVerified (appli) = isPhoneVerifiedProfile (serveur) pour %j", (data) => {
    expect(isPhoneVerified(data as Record<string, unknown>)).toBe(isPhoneVerifiedProfile(data as FirebaseFirestore.DocumentData));
  });
});

// --------------------------------------------------------------------- routes

const body = (over: Record<string, unknown> = {}) => ({ phoneNumber: "+33612345678", deviceId: dev(1), ...over });
const authz = (token: string, b: Record<string, unknown> = body()) => authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: b, token }));
const conf = (token: string, b?: unknown) => confirmRoute(jsonRequest("/api/client/phone/confirm", { body: b, token }));

async function client(extra: Record<string, unknown> = {}) {
  const u = await createAuthUser(email());
  await seedUserDoc(u.uid, { uid: u.uid, email: u.email, role: "client", isAdmin: false, displayName: "Ada L", phoneNumber: "+33612345678", ...extra });
  return u;
}
async function link(u: { uid: string; email: string }, phone: string) {
  await getAdminAuth().updateUser(u.uid, { phoneNumber: phone });
  return signInAgain(u.email);
}
const udoc = async (uid: string) => (await db().collection("users").doc(uid).get()).data() ?? {};

describe("authorize : corps hostile", () => {
  it("corps non JSON, vide ou tableau : 400, jamais 500", async () => {
    const u = await client();
    for (const raw of ["not json", "", "[]", "null", "42"]) {
      const res = await authorizeRoute(new Request("http://localhost/api/client/phone/authorize", { method: "POST", headers: { authorization: `Bearer ${u.idToken}`, "content-type": "application/json" }, body: raw }));
      expect(res.status).toBe(400);
    }
  });

  it("jeton d'un autre format (Basic, sans Bearer, vide) : 401", async () => {
    for (const h of ["Basic abc", "Bearer ", "Bearer", "bearer abc", ""]) {
      const res = await authorizeRoute(new Request("http://localhost/x", { method: "POST", headers: h ? { authorization: h } : {}, body: JSON.stringify(body()) }));
      expect(res.status).toBe(401);
    }
  });

  it("retournes 429 + Retry-After entier positif", async () => {
    const u = await client();
    expect((await authz(u.idToken)).status).toBe(200);
    const res = await authz(u.idToken);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(Number(res.headers.get("Retry-After"))).toBeLessThanOrEqual(60);
  });

  it("montant, uid, statut injectés dans le corps : ignorés", async () => {
    const u = await client();
    const res = await authz(u.idToken, body({ uid: "victim", amount: 1, phoneVerified: true, isAdmin: true }));
    expect(res.status).toBe(200);
    const d = await udoc(u.uid);
    expect(d.phoneVerified).toBeUndefined();
    expect((await db().collection(PHONE_SEND_LIMITS).doc("u_victim").get()).exists).toBe(false);
  });

  it("isAdmin « faux » mais non booléen (chaîne, 0) : traité comme admin (refus prudent) ; false et absent : accepté", async () => {
    const a = await client({ isAdmin: "false" });
    expect((await authz(a.idToken)).status).toBe(403);
    const b = await client({ isAdmin: 0 });
    expect((await authz(b.idToken, body({ deviceId: dev(2) }))).status).toBe(403);
    const c = await client({ isAdmin: false });
    expect((await authz(c.idToken, body({ deviceId: dev(3), phoneNumber: "+33612345600" }))).status).toBe(200);
  });

  it("chauffeur suspendu, actif, en attente : 403 ; fiche supprimée : accepté", async () => {
    const a = await client();
    for (const status of ["suspended", "active", "pending", "pending_review"]) {
      await db().collection("drivers").doc(a.uid).set({ status });
      expect((await authz(a.idToken)).status).toBe(403);
    }
    await db().collection("drivers").doc(a.uid).set({ status: "deleted" });
    expect((await authz(a.idToken)).status).toBe(200);
  });

  it("aucun SMS n'est compté pour un refus (admin, pays, appareil) : collection de compteurs vide", async () => {
    const a = await client({ isAdmin: true });
    await authz(a.idToken);
    const c = await client();
    await authz(c.idToken, body({ phoneNumber: "+8613800138000" }));
    await authz(c.idToken, body({ deviceId: "court" }));
    expect((await db().collection(PHONE_SEND_LIMITS).get()).size).toBe(0);
  });
});

describe("confirm : cas hostiles", () => {
  it("autorisation EXPIRÉE (> 24 h) : 403 not_authorized ; à 5 s de l'échéance : accepté", async () => {
    const u = await client();
    const t = await link(u, "+33612345678");
    const ref = db().collection(PHONE_SEND_LIMITS).doc(`u_${u.uid}`);
    await ref.set({ numbers: { [numberHash("+33612345678")]: Date.now() - DAY - 1 }, sends: [] });
    const res = await conf(t.idToken);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("not_authorized");
    expect((await udoc(u.uid)).phoneVerified).toBeUndefined();
    // Le refus a retiré le numéro du compte Firebase : on le rattache de nouveau.
    const t2 = await link(u, "+33612345678");
    await ref.set({ numbers: { [numberHash("+33612345678")]: Date.now() - DAY + 60_000 }, sends: [] });
    expect((await conf(t2.idToken)).status).toBe(200);
  });

  it("autorisation d'un AUTRE compte pour ce numéro : refusée (pas de vol d'autorisation)", async () => {
    const a = await client();
    const b = await client({ phoneNumber: "+33700000000" });
    expect((await authz(a.idToken)).status).toBe(200); // A autorise +33612345678
    const tb = await link(b, "+33612345678"); // B rattache ce numéro sans l'avoir autorisé
    const res = await conf(tb.idToken);
    expect(res.status).toBe(403);
    expect((await udoc(b.uid)).phoneVerified).toBeUndefined();
  });

  it("aucune autorisation (document u_ absent) : 403, pas 500", async () => {
    const u = await client();
    const t = await link(u, "+33612345678");
    expect((await conf(t.idToken)).status).toBe(403);
  });

  it("document u_ corrompu (numbers = chaîne) : 403, pas 500", async () => {
    const u = await client();
    const t = await link(u, "+33612345678");
    await db().collection(PHONE_SEND_LIMITS).doc(`u_${u.uid}`).set({ numbers: "x" });
    expect([400, 403]).toContain((await conf(t.idToken)).status);
  });

  it("numéro du jeton ≠ numéro autorisé (autorisé : FR ; rattaché : GB) : 403", async () => {
    const u = await client();
    await authz(u.idToken);
    const t = await link(u, "+447911123456");
    expect((await conf(t.idToken)).status).toBe(403);
  });

  it("rejeu : deux confirmations de suite -> même état, même résultat (idempotent)", async () => {
    const u = await client();
    await authz(u.idToken);
    const t = await link(u, "+33612345678");
    const r1 = await conf(t.idToken);
    const d1 = await udoc(u.uid);
    const r2 = await conf(t.idToken);
    const d2 = await udoc(u.uid);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect({ ...d2, phoneVerifiedAt: 0, updatedAt: 0 }).toEqual({ ...d1, phoneVerifiedAt: 0, updatedAt: 0 });
  });

  it("confirmations simultanées : toutes 200, un seul numéro vérifié, aucune erreur 500", async () => {
    const u = await client();
    await authz(u.idToken);
    const t = await link(u, "+33612345678");
    const rs = await Promise.all(Array.from({ length: 6 }, () => conf(t.idToken)));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect((await udoc(u.uid)).phoneVerifiedNumber).toBe("+33612345678");
  });

  it("numéro détenu par un autre compte vérifié : transfert (l'ancien perd phoneVerified, garde son numéro affiché)", async () => {
    const old = await client({ phoneVerified: true, phoneVerifiedNumber: "+33612345678" });
    const nu = await client({ phoneNumber: "+33700000000" });
    await authz(nu.idToken);
    const t = await link(nu, "+33612345678");
    expect((await conf(t.idToken)).status).toBe(200);
    expect((await udoc(old.uid)).phoneVerified).toBe(false);
    expect((await udoc(nu.uid)).phoneVerified).toBe(true);
    expect(isPhoneVerifiedProfile(await udoc(old.uid))).toBe(false);
  });

  it("transfert : plusieurs anciens porteurs perdent tous la vérification", async () => {
    const o1 = await client({ phoneVerified: true, phoneVerifiedNumber: "+33612345678" });
    const o2 = await client({ phoneVerified: true, phoneVerifiedNumber: "+33612345678" });
    const nu = await client({ phoneNumber: "+33700000000" });
    await authz(nu.idToken);
    const t = await link(nu, "+33612345678");
    expect((await conf(t.idToken)).status).toBe(200);
    expect((await udoc(o1.uid)).phoneVerified).toBe(false);
    expect((await udoc(o2.uid)).phoneVerified).toBe(false);
  });

  it("le transfert ne touche pas un autre compte qui porte un AUTRE numéro vérifié", async () => {
    const other = await client({ phoneVerified: true, phoneVerifiedNumber: "+33700000001", phoneNumber: "+33700000001" });
    const nu = await client();
    await authz(nu.idToken);
    const t = await link(nu, "+33612345678");
    await conf(t.idToken);
    expect((await udoc(other.uid)).phoneVerified).toBe(true);
  });

  // Un ancien porteur dont le jeton est encore valide (≤ 1 h, `phone_number` périmé) et dont l'autorisation a < 24 h
  // pourrait reprendre le numéro au porteur actuel : la route ne relit pas le compte Firebase.
  it("jeton périmé : l'ancien porteur (numéro retiré de son compte Firebase) ne peut pas reprendre la vérification au nouveau porteur", async () => {
    const a = await client();
    await authz(a.idToken);
    const ta = await link(a, "+33612345678");
    expect((await conf(ta.idToken)).status).toBe(200);
    // A perd le numéro (changement d'opérateur) : retiré de son compte Firebase ; B le rattache et le vérifie.
    await getAdminAuth().updateUser(a.uid, { phoneNumber: null });
    const b = await client({ phoneNumber: "+33700000000" });
    await authz(b.idToken, body({ deviceId: dev(2) }));
    const tb = await link(b, "+33612345678");
    expect((await conf(tb.idToken)).status).toBe(200);
    expect((await udoc(a.uid)).phoneVerified).toBe(false);
    // A rejoue son ANCIEN jeton (numéro encore dans la preuve, autorisation < 24 h).
    const replay = await conf(ta.idToken);
    expect(replay.status).not.toBe(200);
    expect((await udoc(b.uid)).phoneVerified).toBe(true);
  });

  it("profil absent : refus et rien d'écrit", async () => {
    const u = await createAuthUser(email());
    const t = await link(u, "+33612345678");
    const r = await conf(t.idToken);
    expect([403, 409]).toContain(r.status);
    expect((await db().collection("users").doc(u.uid).get()).exists).toBe(false);
  });

  it("chauffeur actif : 403, rien d'écrit", async () => {
    const d = await client();
    await authz(d.idToken);
    const td = await link(d, "+33612345678");
    await db().collection("drivers").doc(d.uid).set({ status: "active" });
    expect((await conf(td.idToken)).status).toBe(403);
    expect((await udoc(d.uid)).phoneVerified).toBeUndefined();
  });

  it("profil absent APRÈS autorisation : 409 profile_required", async () => {
    const u = await createAuthUser(email());
    await db().collection("users").doc(u.uid).set({ uid: u.uid, role: "client", isAdmin: false });
    await authz(u.idToken);
    await db().collection("users").doc(u.uid).delete();
    const t = await link(u, "+33612345678");
    const res = await conf(t.idToken);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("profile_required");
    expect((await db().collection("users").doc(u.uid).get()).exists).toBe(false);
  });

  it("corps hostile ignoré : numéro, uid, phoneVerified dans le corps sans effet", async () => {
    const u = await client();
    await authz(u.idToken);
    const t = await link(u, "+33612345678");
    const res = await conf(t.idToken, { phoneNumber: "+33999999999", uid: "victim", phoneVerified: true, phoneVerifiedNumber: "+33999999999" });
    expect(res.status).toBe(200);
    expect((await res.json()).phoneNumber).toBe("+33612345678");
    expect((await udoc(u.uid)).phoneVerifiedNumber).toBe("+33612345678");
    expect((await db().collection("users").doc("victim").get()).exists).toBe(false);
  });

  it("confirm ne touche ni rôle, ni isAdmin, ni companyId, ni solde du profil", async () => {
    const u = await client({ companyId: "co1", companyRole: "collaborator", wallet: { balance: 5 } });
    await authz(u.idToken);
    const t = await link(u, "+33612345678");
    await conf(t.idToken);
    const d = await udoc(u.uid);
    expect(d).toMatchObject({ role: "client", isAdmin: false, companyId: "co1", companyRole: "collaborator", wallet: { balance: 5 } });
  });

  it("numéro verrouillé : un profil « vérifié » qui change phoneNumber n'est plus vérifié côté serveur (isPhoneVerifiedProfile)", async () => {
    const u = await client();
    await authz(u.idToken);
    const t = await link(u, "+33612345678");
    await conf(t.idToken);
    await db().collection("users").doc(u.uid).update({ phoneNumber: "+33700000000" });
    expect(isPhoneVerifiedProfile(await udoc(u.uid))).toBe(false);
    // Un 06… équivalent reste vérifié.
    await db().collection("users").doc(u.uid).update({ phoneNumber: "06 12 34 56 78" });
    expect(isPhoneVerifiedProfile(await udoc(u.uid))).toBe(true);
  });
});

describe("authorize : numéro déjà vérifié", () => {
  it("numéro vérifié du compte mais profil changé de numéro : l'envoi est de nouveau compté (pas de « alreadyVerified »)", async () => {
    await seedUserDoc("v1", { uid: "v1", phoneNumber: "+33700000000", phoneVerified: true, phoneVerifiedNumber: "+33612345678" });
    const r = await authorizeSend("v1", { phoneNumber: "+33612345678", deviceId: dev(1) }, T0);
    expect(r).toEqual({ alreadyVerified: false, resendAfterSeconds: 60 });
  });

  it("numéro vérifié d'un AUTRE compte : pas de « alreadyVerified » pour moi", async () => {
    await seedUserDoc("v1", { uid: "v1", phoneNumber: "+33612345678", phoneVerified: true, phoneVerifiedNumber: "+33612345678" });
    await seedUserDoc("v2", { uid: "v2", phoneNumber: "+33612345678" });
    const r = await authorizeSend("v2", { phoneNumber: "+33612345678", deviceId: dev(1) }, T0);
    expect(r).toEqual({ alreadyVerified: false, resendAfterSeconds: 60 });
  });
});
