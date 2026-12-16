// Lot M4b2 (SENSIBLE) : vérification du téléphone par SMS. Pays, E.164 (D-003), plafonds, délai de renvoi, routes
// /api/client/phone/authorize et /confirm (jeton avec et sans `phone_number`, numéro jamais lu dans le corps).
// Émulateurs Firestore + Auth ; aucun SMS réel.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/stripe-server", () => ({
  stripe: { customers: { del: vi.fn() }, paymentIntents: { cancel: vi.fn(), retrieve: vi.fn() }, setupIntents: { cancel: vi.fn(), retrieve: vi.fn() } },
}));
vi.mock("@/lib/emails/reviewRequestEmail", () => ({ sendReviewRequestEmail: vi.fn() }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn().mockResolvedValue({ data: { id: "email_test" }, error: null }) }; } }));
import { ALLOWED_COUNTRIES, allowedCountryOf } from "@/lib/phone/countries";
import { samePhone, toE164 } from "@/lib/phone/e164";
import { getAdminAuth, getAdminFirestore } from "@/lib/firebase/admin-server";
import {
  MAX_SENDS_PER_ACCOUNT_PER_DAY,
  MAX_SENDS_PER_DEVICE_PER_DAY,
  MAX_SENDS_PER_NUMBER_PER_DAY,
  MAX_SENDS_PER_NUMBER_PER_HOUR,
  PHONE_SEND_LIMITS,
  PhoneError,
  authorizeSend,
  deviceHash,
  ipHash,
  isPhoneVerifiedProfile,
  numberHash,
  pairKey,
  parseAuthorizeBody,
} from "@/lib/phone/verification";
import { POST as authorizeRoute } from "@/app/api/client/phone/authorize/route";
import { POST as confirmRoute } from "@/app/api/client/phone/confirm/route";
import { deleteAccount } from "@/lib/account/deleteAccount";
import { createAuthUser, jsonRequest, resetEmulators, seedUserDoc, signInAgain } from "./helpers";
import * as clientPhoneCountries from "../../mobile/apps/client/src/phoneCountries";

const db = () => getAdminFirestore();
const DEVICE = "device-aaaaaaaaaaaaaaaa";
const T0 = Date.UTC(2026, 11, 20, 10, 0, 0);
const H = 3_600_000;
let n = 0;
const email = () => `phone-${++n}@test.dev`;

beforeEach(async () => {
  await resetEmulators();
});

describe("pays autorisés", () => {
  it.each([
    ["+33612345678", "FR"],
    ["+447911123456", "GB"],
    ["+41791234567", "CH"],
    ["+4791234567", "NO"],
    ["+3546123456", "IS"],
    ["+37798123456", "MC"],
    ["+376312345", "AD"],
    ["+14155552671", "US"],
    ["+971501234567", "AE"],
    ["+966512345678", "SA"],
    ["+97455123456", "QA"],
    ["+96551234567", "KW"],
    ["+97336123456", "BH"],
    ["+96891234567", "OM"],
    ["+212612345678", "MA"],
    ["+353851234567", "IE"],
    ["+358401234567", "FI"],
  ])("%s -> %s", (num, iso) => expect(allowedCountryOf(num)).toBe(iso));

  it.each(["+8613800138000", "+919876543210", "+2348012345678", "+905321234567", "+79123456789", "+590690123456", "+262692123456", "+213550123456", "+216 20123456", "+0033612345678", "33612345678", "", "+33"])(
    "refusé : %s",
    (num) => expect(allowedCountryOf(num)).toBeNull()
  );

  it("la liste de l'appli est identique à celle du serveur", () => {
    const norm = (l: readonly { iso: string; dial: string }[]) => l.map((c) => `${c.iso}:${c.dial}`).sort();
    expect(norm(clientPhoneCountries.ALLOWED_COUNTRIES)).toEqual(norm(ALLOWED_COUNTRIES));
  });
});

describe("E.164 et comparaison (D-003)", () => {
  it("normalise les formes courantes", () => {
    expect(toE164("06 12 34 56 78")).toBe("+33612345678");
    expect(toE164("+33 (0)6 12 34 56 78")).toBe("+33612345678");
    expect(toE164("0033612345678")).toBe("+33612345678");
    expect(toE164("+44 7911 123456")).toBe("+447911123456");
    expect(toE164("7911123456")).toBeNull();
    expect(toE164("")).toBeNull();
    expect(toE164(null)).toBeNull();
  });
  it("samePhone : mêmes lignes écrites différemment", () => {
    expect(samePhone("06 12 34 56 78", "+33612345678")).toBe(true);
    expect(samePhone("0033612345678", "+33 6 12 34 56 78")).toBe(true);
  });
  it("samePhone : numéros de pays différents aux 9 derniers chiffres communs -> faux", () => {
    expect(samePhone("+33612345678", "+32612345678")).toBe(false);
  });
  it("samePhone : repli sur les 9 derniers chiffres si l'indicatif manque (anciennes données)", () => {
    expect(samePhone("612345678", "+33612345678")).toBe(true);
  });
  it("samePhone : vide ou trop court -> faux", () => {
    expect(samePhone("", "")).toBe(false);
    expect(samePhone(undefined, "+33612345678")).toBe(false);
    expect(samePhone("1234", "1234")).toBe(false);
  });
});

describe("corps de la requête d'autorisation", () => {
  it("accepte E.164 autorisé + appareil valide", () => {
    expect(parseAuthorizeBody({ phoneNumber: "+33612345678", deviceId: DEVICE })).toEqual({ phoneNumber: "+33612345678", deviceId: DEVICE });
  });
  it("refuse un numéro non E.164", () => {
    expect(() => parseAuthorizeBody({ phoneNumber: "0612345678", deviceId: DEVICE })).toThrow(PhoneError);
  });
  it("refuse un pays non autorisé (code country_not_allowed)", () => {
    try {
      parseAuthorizeBody({ phoneNumber: "+8613800138000", deviceId: DEVICE });
      throw new Error("aurait dû échouer");
    } catch (e) {
      expect((e as PhoneError).code).toBe("country_not_allowed");
    }
  });
  it("refuse un identifiant d'appareil absent ou mal formé", () => {
    expect(() => parseAuthorizeBody({ phoneNumber: "+33612345678" })).toThrow(PhoneError);
    expect(() => parseAuthorizeBody({ phoneNumber: "+33612345678", deviceId: "court" })).toThrow(PhoneError);
  });
});

async function limitCode(uid: string, num: string, device: string, now: number): Promise<string | null> {
  try {
    await authorizeSend(uid, { phoneNumber: num, deviceId: device }, now);
    return null;
  } catch (e) {
    if (e instanceof PhoneError) return e.code;
    throw e;
  }
}

describe("plafonds et délai de renvoi", () => {
  it("renvoi avant 60 s : refusé avec le délai restant ; après 60 s : accepté", async () => {
    await seedUserDoc("u1", { uid: "u1", role: "client" });
    expect(await limitCode("u1", "+33612345678", DEVICE, T0)).toBeNull();
    expect(await limitCode("u1", "+33612345678", DEVICE, T0 + 59_000)).toBe("resend_too_soon");
    expect(await limitCode("u1", "+33612345678", DEVICE, T0 + 60_000)).toBeNull();
  });

  it(`par numéro : ${MAX_SENDS_PER_NUMBER_PER_HOUR} par heure, ${MAX_SENDS_PER_NUMBER_PER_DAY} par jour`, async () => {
    const num = "+33612345678";
    // Plafond par COUPLE compte + numéro : un seul compte ici.
    for (let i = 0; i < MAX_SENDS_PER_NUMBER_PER_HOUR; i += 1) {
      expect(await limitCode("a", num, `device-${i}-aaaaaaaaaaaaaa`, T0 + i * 61_000)).toBeNull();
    }
    expect(await limitCode("a", num, "device-9-aaaaaaaaaaaaaa", T0 + 4 * 61_000)).toBe("number_hourly_limit");
    // Deux envois de plus après une heure, puis le plafond du jour.
    expect(await limitCode("a", num, "device-b1-aaaaaaaaaaaaa", T0 + H + 400_000)).toBeNull();
    expect(await limitCode("a", num, "device-b2-aaaaaaaaaaaaa", T0 + H + 500_000)).toBeNull();
    expect(MAX_SENDS_PER_NUMBER_PER_DAY).toBe(5);
    expect(await limitCode("a", num, "device-b3-aaaaaaaaaaaaa", T0 + H + 600_000)).toBe("number_daily_limit");
    // Le lendemain, c'est de nouveau possible.
    expect(await limitCode("a", num, "device-c1-aaaaaaaaaaaaa", T0 + 25 * H)).toBeNull();
  });

  it(`par appareil : ${MAX_SENDS_PER_DEVICE_PER_DAY} par jour, quels que soient le compte et le numéro`, async () => {
    for (let i = 0; i < MAX_SENDS_PER_DEVICE_PER_DAY; i += 1) {
      expect(await limitCode(`d${i}`, `+3361234567${i}`, DEVICE, T0 + i * 1000)).toBeNull();
    }
    expect(await limitCode("d9", "+33712345678", DEVICE, T0 + 10_000)).toBe("device_daily_limit");
    // Un autre appareil n'est pas touché.
    expect(await limitCode("d9", "+33712345678", "device-other-aaaaaaaaaa", T0 + 10_000)).toBeNull();
  });

  it(`par compte : ${MAX_SENDS_PER_ACCOUNT_PER_DAY} par jour même en changeant d'appareil et de numéro`, async () => {
    for (let i = 0; i < MAX_SENDS_PER_ACCOUNT_PER_DAY; i += 1) {
      expect(await limitCode("acct", `+3361234567${i}`, `device-${i}-bbbbbbbbbbbbbb`, T0 + i * 1000)).toBeNull();
    }
    expect(await limitCode("acct", "+33712345679", "device-new-bbbbbbbbbbbb", T0 + 10_000)).toBe("account_daily_limit");
  });

  it("un refus ne consomme pas de plafond", async () => {
    const num = "+33612345678";
    expect(await limitCode("u1", num, DEVICE, T0)).toBeNull();
    for (let i = 0; i < 4; i += 1) expect(await limitCode("u1", num, DEVICE, T0 + 1000 * (i + 1))).toBe("resend_too_soon");
    const snap = await db().collection(PHONE_SEND_LIMITS).doc(`p_${pairKey("u1", num)}`).get();
    expect(snap.get("sends")).toHaveLength(1);
  });

  it("aucun numéro en clair n'est stocké", async () => {
    await limitCode("u1", "+33612345678", DEVICE, T0);
    const docs = await db().collection(PHONE_SEND_LIMITS).get();
    expect(JSON.stringify(docs.docs.map((d) => [d.id, d.data()]))).not.toContain("612345678");
    expect(JSON.stringify(docs.docs.map((d) => [d.id, d.data()]))).not.toContain(DEVICE);
  });

  it("numéro déjà vérifié pour ce compte : pas de SMS, pas de plafond consommé", async () => {
    await seedUserDoc("v1", { uid: "v1", phoneNumber: "+33612345678", phoneVerified: true, phoneVerifiedNumber: "+33612345678" });
    const r = await authorizeSend("v1", { phoneNumber: "+33612345678", deviceId: DEVICE }, T0);
    expect(r).toEqual({ alreadyVerified: true });
    expect((await db().collection(PHONE_SEND_LIMITS).get()).size).toBe(0);
  });
});

describe("isPhoneVerifiedProfile", () => {
  it("vrai seulement si le numéro vérifié est celui du profil", () => {
    expect(isPhoneVerifiedProfile({ phoneVerified: true, phoneVerifiedNumber: "+33612345678", phoneNumber: "+33612345678" })).toBe(true);
    expect(isPhoneVerifiedProfile({ phoneVerified: true, phoneVerifiedNumber: "+33612345678", phoneNumber: "+33700000000" })).toBe(false);
    expect(isPhoneVerifiedProfile({ phoneVerified: true, phoneNumber: "+33612345678" })).toBe(false);
    expect(isPhoneVerifiedProfile({ phoneVerified: "true", phoneVerifiedNumber: "+33612345678", phoneNumber: "+33612345678" })).toBe(false);
    expect(isPhoneVerifiedProfile(undefined)).toBe(false);
  });
});

// --------------------------------------------------------------------- routes

const authBody = (over: Record<string, unknown> = {}) => ({ phoneNumber: "+33612345678", deviceId: DEVICE, ...over });

async function clientWithProfile(extra: Record<string, unknown> = {}) {
  const u = await createAuthUser(email());
  await seedUserDoc(u.uid, { uid: u.uid, email: u.email, role: "client", isAdmin: false, displayName: "Ada L", phoneNumber: "+33612345678", ...extra });
  return u;
}

// Rattache un numéro au compte Firebase (ce que fait l'appli après le code SMS) puis relit un jeton neuf.
async function withLinkedPhone(u: { uid: string; email: string }, phone: string) {
  await getAdminAuth().updateUser(u.uid, { phoneNumber: phone });
  return signInAgain(u.email);
}

describe("POST /api/client/phone/authorize", () => {
  it("sans jeton : 401", async () => {
    const res = await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody() }));
    expect(res.status).toBe(401);
  });

  it("jeton invalide : 401", async () => {
    const res = await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: "pas-un-jeton" }));
    expect(res.status).toBe(401);
  });

  it("autorise un envoi, annonce 60 s avant renvoi, refuse le renvoi immédiat avec Retry-After", async () => {
    const u = await clientWithProfile();
    const ok = await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ alreadyVerified: false, resendAfterSeconds: 60 });
    const again = await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    expect(again.status).toBe(429);
    expect((await again.json()).code).toBe("resend_too_soon");
    expect(Number(again.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("pays non autorisé : 400 country_not_allowed, rien n'est compté", async () => {
    const u = await clientWithProfile();
    const res = await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody({ phoneNumber: "+8613800138000" }), token: u.idToken }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("country_not_allowed");
    expect((await db().collection(PHONE_SEND_LIMITS).get()).size).toBe(0);
  });

  it("numéro non E.164 : 400", async () => {
    const u = await clientWithProfile();
    const res = await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody({ phoneNumber: "06 12 34 56 78" }), token: u.idToken }));
    expect(res.status).toBe(400);
  });

  it("un identifiant de compte dans le corps est ignoré : le compte est celui du jeton", async () => {
    const u = await clientWithProfile();
    const res = await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody({ uid: "autre", userId: "autre" }), token: u.idToken }));
    expect(res.status).toBe(200);
    expect((await db().collection(PHONE_SEND_LIMITS).doc(`u_${u.uid}`).get()).exists).toBe(true);
    expect((await db().collection(PHONE_SEND_LIMITS).doc("u_autre").get()).exists).toBe(false);
  });

  it("compte administrateur : 403 not_client", async () => {
    const u = await clientWithProfile({ isAdmin: true });
    const res = await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    expect(res.status).toBe(403);
  });

  it("compte chauffeur actif ou en attente : 403 ; chauffeur refusé : accepté", async () => {
    const a = await clientWithProfile();
    await db().collection("drivers").doc(a.uid).set({ status: "active" });
    expect((await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: a.idToken }))).status).toBe(403);
    await db().collection("drivers").doc(a.uid).set({ status: "pending" });
    expect((await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: a.idToken }))).status).toBe(403);
    await db().collection("drivers").doc(a.uid).set({ status: "rejected" });
    expect((await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: a.idToken }))).status).toBe(200);
  });
});

describe("POST /api/client/phone/confirm", () => {
  it("sans jeton : 401", async () => {
    expect((await confirmRoute(jsonRequest("/api/client/phone/confirm", { body: {} }))).status).toBe(401);
  });

  it("jeton SANS phone_number : 400 phone_not_verified, même si le corps affirme un numéro", async () => {
    const u = await clientWithProfile();
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { body: { phoneNumber: "+33612345678", phoneVerified: true }, token: u.idToken }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("phone_not_verified");
    const doc = await db().collection("users").doc(u.uid).get();
    expect(doc.get("phoneVerified")).toBeUndefined();
  });

  it("jeton avec phone_number après autorisation : écrit phoneVerified et le numéro E.164", async () => {
    const u = await clientWithProfile({ phoneNumber: "0612345678" });
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    const t = await withLinkedPhone(u, "+33612345678");
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verified: true, phoneNumber: "+33612345678" });
    const doc = (await db().collection("users").doc(u.uid).get()).data()!;
    expect(doc.phoneVerified).toBe(true);
    expect(doc.phoneNumber).toBe("+33612345678");
    expect(doc.phoneVerifiedNumber).toBe("+33612345678");
    expect(doc.phoneVerifiedAt).toBeTruthy();
    expect(isPhoneVerifiedProfile(doc)).toBe(true);
  });

  it("numéro rattaché sans autorisation d'envoi : 403 not_authorized (aucune écriture)", async () => {
    const u = await clientWithProfile();
    const t = await withLinkedPhone(u, "+33612345678");
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("not_authorized");
    expect((await db().collection("users").doc(u.uid).get()).get("phoneVerified")).toBeUndefined();
  });

  it("autorisation pour un AUTRE numéro : refusé", async () => {
    const u = await clientWithProfile();
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody({ phoneNumber: "+33712345678" }), token: u.idToken }));
    const t = await withLinkedPhone(u, "+33612345678");
    expect((await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }))).status).toBe(403);
  });

  it("numéro d'un pays non autorisé dans le jeton : 400 country_not_allowed", async () => {
    const u = await clientWithProfile();
    const t = await withLinkedPhone(u, "+8613800138000");
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("country_not_allowed");
  });

  it("profil absent : 409 profile_required", async () => {
    const u = await createAuthUser(email());
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    const t = await withLinkedPhone(u, "+33612345678");
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }));
    expect(res.status).toBe(409);
    expect((await db().collection("users").doc(u.uid).get()).exists).toBe(false);
  });

  it("changement de numéro : le nouveau remplace l'ancien", async () => {
    const u = await clientWithProfile();
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    const t1 = await withLinkedPhone(u, "+33612345678");
    await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t1.idToken }));
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody({ phoneNumber: "+447911123456", deviceId: "device-two-aaaaaaaaaaaaa" }), token: t1.idToken }));
    const t2 = await withLinkedPhone(u, "+447911123456");
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t2.idToken }));
    expect(res.status).toBe(200);
    expect((await db().collection("users").doc(u.uid).get()).get("phoneVerifiedNumber")).toBe("+447911123456");
  });

  it("un autre profil qui portait ce numéro comme vérifié le perd", async () => {
    await seedUserDoc("old", { uid: "old", phoneNumber: "+33612345678", phoneVerified: true, phoneVerifiedNumber: "+33612345678" });
    const u = await clientWithProfile();
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    const t = await withLinkedPhone(u, "+33612345678");
    expect((await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }))).status).toBe(200);
    expect((await db().collection("users").doc("old").get()).get("phoneVerified")).toBe(false);
  });

  it("compte administrateur : 403", async () => {
    const u = await clientWithProfile({ isAdmin: true });
    const t = await withLinkedPhone(u, "+33612345678");
    expect((await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }))).status).toBe(403);
  });
});

// ----------------------------------------------------------------- aller-retour 1 (sécurité / QA)

describe("confirm : le numéro ne devient pas un moyen de connexion", () => {
  it("après confirmation, le numéro est retiré du compte Firebase ; un 2e appel avec le même jeton répond OK", async () => {
    const u = await clientWithProfile();
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    const t = await withLinkedPhone(u, "+33612345678");
    expect((await getAdminAuth().getUser(u.uid)).phoneNumber).toBe("+33612345678");
    expect((await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }))).status).toBe(200);
    const after = await getAdminAuth().getUser(u.uid);
    expect(after.phoneNumber).toBeUndefined();
    expect(after.providerData.some((p) => p.providerId === "phone")).toBe(false);
    expect((await db().collection("users").doc(u.uid).get()).get("phoneVerifiedNumber")).toBe("+33612345678");
    // Jeton ancien (porte encore phone_number) : déjà vérifié pour ce numéro -> OK, sans réécriture.
    expect((await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }))).status).toBe(200);
  });

  it("jeton périmé : le numéro n'est plus celui du compte Firebase -> refus", async () => {
    const u = await clientWithProfile();
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    const t = await withLinkedPhone(u, "+33612345678");
    await getAdminAuth().updateUser(u.uid, { phoneNumber: "+33712345678" });
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("phone_not_verified");
    expect((await db().collection("users").doc(u.uid).get()).get("phoneVerified")).toBeUndefined();
  });

  it("transfert : le nouveau porteur prend le numéro, l'ancien perd la vérification", async () => {
    const a = await clientWithProfile();
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: a.idToken }));
    const ta = await withLinkedPhone(a, "+33612345678");
    await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: ta.idToken }));
    const b = await clientWithProfile({ phoneNumber: "+33700000000" });
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody({ deviceId: "device-two-aaaaaaaaaaaaa" }), token: b.idToken }));
    // Le numéro n'est plus lié au compte de A (retiré à la confirmation) : B peut le rattacher sans conflit.
    const tb = await withLinkedPhone(b, "+33612345678");
    expect((await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: tb.idToken }))).status).toBe(200);
    expect((await db().collection("users").doc(a.uid).get()).get("phoneVerified")).toBe(false);
    expect((await db().collection("users").doc(b.uid).get()).get("phoneVerified")).toBe(true);
  });
});

describe("plafonds : adresse IP et plafond global", () => {
  afterEach(() => {
    delete process.env.PHONE_GLOBAL_DAILY_LIMIT;
  });

  it("par adresse IP : 10 autorisations par jour, tous comptes et numéros confondus", async () => {
    for (let i = 0; i < 10; i += 1) {
      await authorizeSend(`ip${i}`, { phoneNumber: `+3361234${String(i).padStart(2, "0")}00`, deviceId: `device-ip-${i}-aaaaaaaaaaaa`, ip: "203.0.113.7" }, T0 + i);
    }
    let code: string | null = null;
    try {
      await authorizeSend("ip99", { phoneNumber: "+33698765400", deviceId: "device-ip-99-aaaaaaaaaaa", ip: "203.0.113.7" }, T0 + 20);
    } catch (e) {
      code = e instanceof PhoneError ? e.code : "autre";
    }
    expect(code).toBe("ip_daily_limit");
    // Une autre adresse n'est pas touchée.
    await authorizeSend("ip98", { phoneNumber: "+33698765401", deviceId: "device-ip-98-aaaaaaaaaaa", ip: "203.0.113.8" }, T0 + 30);
  });

  it("l'adresse IP de x-forwarded-for est lue par la route (1re adresse) et jamais stockée en clair", async () => {
    const u = await clientWithProfile();
    const headers = { "x-forwarded-for": "198.51.100.23, 10.0.0.1" };
    expect((await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken, headers }))).status).toBe(200);
    const ids = (await db().collection(PHONE_SEND_LIMITS).get()).docs.map((d) => d.id);
    expect(ids).toContain(`i_${ipHash("198.51.100.23")}`);
    expect(JSON.stringify(ids)).not.toContain("198.51.100.23");
  });

  it("plafond global journalier (PHONE_GLOBAL_DAILY_LIMIT) : refus 429 au-delà, avec Retry-After jusqu'à minuit UTC", async () => {
    process.env.PHONE_GLOBAL_DAILY_LIMIT = "3";
    for (let i = 0; i < 3; i += 1) {
      await authorizeSend(`g${i}`, { phoneNumber: `+3361111110${i}`, deviceId: `device-g-${i}-aaaaaaaaaaaaa` }, T0 + i);
    }
    try {
      await authorizeSend("g9", { phoneNumber: "+33611111199", deviceId: "device-g-9-aaaaaaaaaaaaa" }, T0 + 10);
      throw new Error("aurait dû échouer");
    } catch (e) {
      expect(e).toBeInstanceOf(PhoneError);
      expect((e as PhoneError).code).toBe("global_daily_limit");
      expect((e as PhoneError).retryAfterSeconds).toBe(Math.ceil((Date.UTC(2026, 11, 21) - (T0 + 10)) / 1000));
    }
    // Le lendemain, le compteur repart.
    await authorizeSend("g9", { phoneNumber: "+33611111199", deviceId: "device-g-9-aaaaaaaaaaaaa" }, Date.UTC(2026, 11, 21, 0, 0, 1));
  });

  it("un refus ne consomme pas le plafond global", async () => {
    process.env.PHONE_GLOBAL_DAILY_LIMIT = "2";
    await authorizeSend("g1", { phoneNumber: "+33611111101", deviceId: "device-h-1-aaaaaaaaaaaaa" }, T0);
    await authorizeSend("g1", { phoneNumber: "+33611111101", deviceId: "device-h-1-aaaaaaaaaaaaa" }, T0 + 1).catch(() => undefined); // délai de renvoi
    await authorizeSend("g2", { phoneNumber: "+33611111102", deviceId: "device-h-2-aaaaaaaaaaaaa" }, T0 + 2);
  });
});

describe("empreintes : secret serveur", () => {
  afterEach(() => {
    delete process.env.PHONE_HASH_SECRET;
    delete process.env.VERCEL;
  });

  it("avec un secret : empreintes différentes de celles de la valeur de test, et dépendantes du secret", () => {
    const base = numberHash("+33612345678");
    process.env.PHONE_HASH_SECRET = "un-secret-de-test-assez-long-1";
    const a = numberHash("+33612345678");
    process.env.PHONE_HASH_SECRET = "un-secret-de-test-assez-long-2";
    const b = numberHash("+33612345678");
    expect(new Set([base, a, b]).size).toBe(3);
    expect(deviceHash("x".repeat(20))).not.toContain("x");
  });

  it("déploiement (VERCEL) sans PHONE_HASH_SECRET : 503, aucune écriture", async () => {
    process.env.VERCEL = "1";
    await expect(authorizeSend("u1", { phoneNumber: "+33612345678", deviceId: DEVICE }, T0)).rejects.toMatchObject({ status: 503, code: "service_unavailable" });
    expect((await db().collection(PHONE_SEND_LIMITS).get()).size).toBe(0);
  });

  it("route authorize sans secret sur un déploiement : 503", async () => {
    const u = await clientWithProfile();
    process.env.VERCEL = "1";
    const res = await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    expect(res.status).toBe(503);
  });
});

describe("corps : E.164 strict et longueur par pays", () => {
  it.each(["+330612345678", "+33812345678", "+3361234567", "+1415555267", "+33 6 12 34 56 78", "0033612345678"])("refusé : %s", (num) => {
    expect(() => parseAuthorizeBody({ phoneNumber: num, deviceId: DEVICE })).toThrow(PhoneError);
  });
  it.each(["+33612345678", "+447911123456", "+14155552671", "+41791234567", "+212612345678", "+4915112345678"])("accepté : %s", (num) => {
    expect(parseAuthorizeBody({ phoneNumber: num, deviceId: DEVICE }).phoneNumber).toBe(num);
  });
});

describe("suppression du compte", () => {
  it("efface les autorisations d'envoi (u_<uid>) du compte", async () => {
    const u = await clientWithProfile();
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    expect((await db().collection(PHONE_SEND_LIMITS).doc(`u_${u.uid}`).get()).exists).toBe(true);
    await deleteAccount(u.uid, { uid: u.uid, role: "self" });
    expect((await db().collection(PHONE_SEND_LIMITS).doc(`u_${u.uid}`).get()).exists).toBe(false);
  });
});

// ----------------------------------------------------------------- aller-retour 2

describe("confirm : aucun compte connectable par SMS, quel que soit le résultat", () => {
  it("refus (aucune autorisation d'envoi) : le numéro est quand même retiré du compte Firebase", async () => {
    const u = await clientWithProfile();
    const t = await withLinkedPhone(u, "+33612345678");
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }));
    expect(res.status).toBe(403);
    expect((await getAdminAuth().getUser(u.uid)).phoneNumber).toBeUndefined();
    expect((await db().collection("users").doc(u.uid).get()).get("phoneVerified")).toBeUndefined();
  });

  it("refus (pays non autorisé) : numéro retiré aussi", async () => {
    const u = await clientWithProfile();
    const t = await withLinkedPhone(u, "+819012345678");
    expect((await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }))).status).toBe(400);
    expect((await getAdminAuth().getUser(u.uid)).phoneNumber).toBeUndefined();
  });

  it("jeton sans numéro mais compte portant un numéro (jeton périmé) : refus et numéro retiré", async () => {
    const u = await clientWithProfile();
    await getAdminAuth().updateUser(u.uid, { phoneNumber: "+33612345678" });
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: u.idToken }));
    expect(res.status).toBe(400);
    expect((await getAdminAuth().getUser(u.uid)).phoneNumber).toBeUndefined();
  });

  it("déjà vérifié : OK même avec un jeton sans numéro (contrôlé avant le test du numéro du jeton)", async () => {
    const u = await clientWithProfile();
    await authorizeRoute(jsonRequest("/api/client/phone/authorize", { body: authBody(), token: u.idToken }));
    const t = await withLinkedPhone(u, "+33612345678");
    expect((await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: t.idToken }))).status).toBe(200);
    const fresh = await signInAgain(u.email);
    const res = await confirmRoute(jsonRequest("/api/client/phone/confirm", { token: fresh.idToken }));
    expect(res.status).toBe(200);
    expect((await res.json()).phoneNumber).toBe("+33612345678");
  });
});

describe("plafond global : alerte, coupure des seuls comptes récents", () => {
  afterEach(() => {
    delete process.env.PHONE_GLOBAL_DAILY_LIMIT;
  });

  it("au seuil : une alerte par jour (alertedAt), compte récent refusé, compte ancien (> 24 h) autorisé", async () => {
    const N = Date.now();
    process.env.PHONE_GLOBAL_DAILY_LIMIT = "1";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const recent = await createAuthUser(email());
    const old = await createAuthUser(email());
    await authorizeSend(recent.uid, { phoneNumber: "+33611111101", deviceId: "device-r-1-aaaaaaaaaaaaa" }, N);
    await expect(authorizeSend(recent.uid, { phoneNumber: "+33611111102", deviceId: "device-r-2-aaaaaaaaaaaaa" }, N + 120_000)).rejects.toMatchObject({ code: "global_daily_limit" });
    const day = new Date(N).toISOString().slice(0, 10);
    expect((await db().collection(PHONE_SEND_LIMITS).doc(`g_${day}`).get()).get("alertedAt")).toBeTruthy();
    // L'émulateur ignore la date de création importée : on simule un compte vieux de 3 jours.
    const authAdmin = getAdminAuth();
    const real = authAdmin.getUser.bind(authAdmin);
    const spy = vi.spyOn(authAdmin, "getUser").mockImplementation(async (id: string) => {
      const r = await real(id);
      return id === old.uid ? ({ ...r, metadata: { creationTime: new Date(N - 3 * 86_400_000).toUTCString() } } as typeof r) : r;
    });
    await expect(authorizeSend(old.uid, { phoneNumber: "+33611111103", deviceId: "device-r-3-aaaaaaaaaaaaa" }, N + 240_000)).resolves.toMatchObject({ alreadyVerified: false });
    spy.mockRestore();
    const alerts = warn.mock.calls.filter((c) => String(c[0]).includes("phone_global_daily_limit_reached"));
    expect(alerts.length).toBe(1);
    warn.mockRestore();
  });
});
