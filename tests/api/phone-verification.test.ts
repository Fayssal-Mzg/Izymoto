// Lot M4b2 (SENSIBLE) : vérification du téléphone par SMS. Pays, E.164 (D-003), plafonds, délai de renvoi, routes
// /api/client/phone/authorize et /confirm (jeton avec et sans `phone_number`, numéro jamais lu dans le corps).
// Émulateurs Firestore + Auth ; aucun SMS réel.
import { beforeEach, describe, expect, it } from "vitest";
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
  isPhoneVerifiedProfile,
  numberHash,
  parseAuthorizeBody,
} from "@/lib/phone/verification";
import { POST as authorizeRoute } from "@/app/api/client/phone/authorize/route";
import { POST as confirmRoute } from "@/app/api/client/phone/confirm/route";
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
    for (let i = 0; i < MAX_SENDS_PER_NUMBER_PER_HOUR; i += 1) {
      expect(await limitCode(`a${i}`, num, `device-${i}-aaaaaaaaaaaaaa`, T0 + i * 61_000)).toBeNull();
    }
    expect(await limitCode("a9", num, "device-9-aaaaaaaaaaaaaa", T0 + 4 * 61_000)).toBe("number_hourly_limit");
    // Deux envois de plus après une heure, puis le plafond du jour.
    expect(await limitCode("b1", num, "device-b1-aaaaaaaaaaaaa", T0 + H + 400_000)).toBeNull();
    expect(await limitCode("b2", num, "device-b2-aaaaaaaaaaaaa", T0 + H + 500_000)).toBeNull();
    expect(MAX_SENDS_PER_NUMBER_PER_DAY).toBe(5);
    expect(await limitCode("b3", num, "device-b3-aaaaaaaaaaaaa", T0 + H + 600_000)).toBe("number_daily_limit");
    // Le lendemain, c'est de nouveau possible.
    expect(await limitCode("c1", num, "device-c1-aaaaaaaaaaaaa", T0 + 25 * H)).toBeNull();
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
    const snap = await db().collection(PHONE_SEND_LIMITS).doc(`n_${numberHash(num)}`).get();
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
