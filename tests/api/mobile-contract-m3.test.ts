// QA lot M3 : contrat entre l'appli Chauffeur et les routes serveur. Le VRAI client de l'appli
// (mobile/packages/shared : apiPost / runRideAction / apiErrorMessage) est branché sur les
// gestionnaires de routes ; on vérifie les codes, les corps d'erreur et les messages affichés.
// Émulateurs Firestore + Auth `demo-izymoto` ; Stripe et Resend mockés.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

vi.mock("@/lib/stripe-server", () => ({ stripe: { paymentIntents: { create: vi.fn(), retrieve: vi.fn(), cancel: vi.fn() }, webhooks: { constructEvent: vi.fn() } } }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn().mockResolvedValue({ data: { id: "e" }, error: null }) }; } }));

import { POST as ridesRoute } from "@/app/api/rides/[action]/route";
import { POST as availabilityRoute } from "@/app/api/driver/availability/route";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { refreshRidePool } from "@/lib/rides/pool";
import { createAuthUser, resetEmulators, seedUserDoc } from "./helpers";
import { apiPost, ApiError, type FetchLike } from "../../mobile/packages/shared/src/apiClient";
import { apiErrorMessage, RIDE_ACTION_PATH, type RideAction } from "../../mobile/packages/shared/src/rides";

const db = () => getAdminFirestore();
const BASE = "https://staging.example.test";

// Route de l'appli -> gestionnaire serveur (même requête que celle envoyée par fetch dans l'appli).
const fetchToRoutes: FetchLike = async (url, init) => {
  const path = url.slice(BASE.length);
  const req = new Request(`http://localhost${path}`, { method: init.method, headers: init.headers, body: init.body });
  const action = path.split("/").pop() as string;
  const res = path.startsWith("/api/rides/")
    ? await ridesRoute(req, { params: { action } })
    : path === "/api/driver/availability"
      ? await availabilityRoute(req)
      : new Response(JSON.stringify({ error: "route inconnue" }), { status: 404 });
  return { ok: res.ok, status: res.status, json: () => res.json() };
};

const call = (action: RideAction, token: string, body: Record<string, unknown>) => apiPost(BASE, RIDE_ACTION_PATH[action], token, body, fetchToRoutes);
const fail = async (p: Promise<unknown>): Promise<ApiError> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError);
    return e as ApiError;
  }
  throw new Error("la requête aurait dû échouer");
};

let n = 0;
async function mkDriver(over: { status?: string; availability?: string } = {}) {
  const u = await createAuthUser(`m3-${++n}@test.dev`);
  await seedUserDoc(u.uid, { email: u.email, isAdmin: false, role: "driver" });
  await db().collection("drivers").doc(u.uid).set({ uid: u.uid, status: over.status ?? "active", availability: over.availability ?? "online", phone: "+33698760000" });
  return { uid: u.uid, token: u.idToken };
}
async function seedWaiting(id: string, over: Record<string, unknown> = {}) {
  await db().collection("bookings").doc(id).set({
    userId: "passager-1", status: "awaiting_driver", paymentStatus: "authorized", prix: 80, distance: 20, duree: 35,
    reservationId: `CMD-${id}`, prioriteReservation: false, reservationDate: Timestamp.fromMillis(Date.now() + 10 * 864e5),
    createdAt: Timestamp.now(), name: "Jean", phone: "+33612345678", depart: "1 rue A", arrivee: "2 rue B", ...over,
  });
  await refreshRidePool(id);
}

beforeEach(async () => {
  await resetEmulators();
});

describe("M3 : codes et messages d'erreur vus par l'appli", () => {
  it("ALREADY_TAKEN : 409, code, message serveur ET message de l'appli", async () => {
    const a = await mkDriver();
    const b = await mkDriver();
    await seedWaiting("c1");
    await call("accept", a.token, { bookingId: "c1" });
    const err = await fail(call("accept", b.token, { bookingId: "c1" }));
    expect([err.status, err.code]).toEqual([409, "ALREADY_TAKEN"]);
    expect(err.message).toBe("Cette course a déjà été acceptée.");
    expect(apiErrorMessage(err)).toBe("Cette course a déjà été acceptée.");
  });

  it("DRIVER_OFFLINE : 409 et message de l'appli", async () => {
    const d = await mkDriver({ availability: "offline" });
    await seedWaiting("c1");
    const err = await fail(call("accept", d.token, { bookingId: "c1" }));
    expect([err.status, err.code]).toEqual([409, "DRIVER_OFFLINE"]);
    expect(apiErrorMessage(err)).toBe("Vous devez être en service pour accepter une course.");
  });

  it("OWN_RIDE : 403 et message de l'appli", async () => {
    const d = await mkDriver();
    await seedWaiting("c1", { userId: d.uid });
    const err = await fail(call("accept", d.token, { bookingId: "c1" }));
    expect([err.status, err.code]).toEqual([403, "OWN_RIDE"]);
    expect(apiErrorMessage(err)).toBe("Vous ne pouvez pas accepter votre propre course.");
  });

  it("BAD_STATE : démarrer deux fois, libérer après démarrage, terminer deux fois", async () => {
    const d = await mkDriver();
    await seedWaiting("c1");
    await call("accept", d.token, { bookingId: "c1" });
    await call("start", d.token, { bookingId: "c1" });
    const again = await fail(call("start", d.token, { bookingId: "c1" }));
    const late = await fail(call("release", d.token, { bookingId: "c1", reason: "panne" }));
    await call("complete", d.token, { bookingId: "c1" });
    const twice = await fail(call("complete", d.token, { bookingId: "c1" }));
    for (const err of [again, late, twice]) {
      expect([err.status, err.code]).toEqual([409, "BAD_STATE"]);
      expect(apiErrorMessage(err)).toBe("La course n'est pas dans le bon état.");
    }
  });

  it("autres codes que l'appli traduit : NOT_FOUND, NOT_YOUR_RIDE, REASON_REQUIRED, DRIVER_NOT_ACTIVE", async () => {
    const a = await mkDriver();
    const b = await mkDriver();
    const pending = await mkDriver({ status: "pending" });
    await seedWaiting("c1");
    await call("accept", a.token, { bookingId: "c1" });
    const cases: Array<[() => Promise<unknown>, number, string]> = [
      [() => call("accept", a.token, { bookingId: "absente" }), 404, "NOT_FOUND"],
      [() => call("start", b.token, { bookingId: "c1" }), 403, "NOT_YOUR_RIDE"],
      [() => call("release", a.token, { bookingId: "c1", reason: "  " }), 400, "REASON_REQUIRED"],
      [() => call("accept", pending.token, { bookingId: "c1" }), 403, "DRIVER_NOT_ACTIVE"],
    ];
    for (const [p, status, code] of cases) {
      const err = await fail(p());
      expect([err.status, err.code], code).toEqual([status, code]);
      expect(apiErrorMessage(err), code).not.toBe("L'action n'a pas pu aboutir. Vérifiez votre connexion et réessayez.");
    }
  });

  it("sans jeton valide : 401 -> « session expirée » (jamais d'erreur brute)", async () => {
    const err = await fail(call("accept", "jeton-invalide", { bookingId: "c1" }));
    expect(err.status).toBe(401);
    expect(apiErrorMessage(err)).toBe("Votre session a expiré. Reconnectez-vous.");
  });

  it("l'appli n'envoie que { bookingId } (+ reason pour libérer) : un uid ou un montant injecté est ignoré par le serveur", async () => {
    const a = await mkDriver();
    const b = await mkDriver();
    await seedWaiting("c1", { prix: 80 });
    await call("accept", a.token, { bookingId: "c1", driverId: b.uid, uid: b.uid, prix: 1, driverShareCents: 99999 });
    const bk = (await db().collection("bookings").doc("c1").get()).data()!;
    expect(bk.driverId).toBe(a.uid);
    expect(bk.prix).toBe(80);
    expect(bk.driverShareCents).toBe(6400);
  });
});

describe("M3 : /api/driver/availability tel que l'appelle l'appli", () => {
  const setAv = (token: string, value: unknown) => apiPost(BASE, "/api/driver/availability", token, { availability: value }, fetchToRoutes);

  it("online / offline : 200, corps { availability }, journal d'audit, idempotent", async () => {
    const d = await mkDriver({ availability: "offline" });
    expect(await setAv(d.token, "online")).toEqual({ availability: "online" });
    expect(await setAv(d.token, "online")).toEqual({ availability: "online" });
    expect(await setAv(d.token, "offline")).toEqual({ availability: "offline" });
    expect((await db().collection("drivers").doc(d.uid).get()).data()?.availability).toBe("offline");
    const logs = await db().collection("auditLogs").where("action", "==", "driver.availability").get();
    expect(logs.size).toBe(2); // le 2e « online » identique n'est pas rejournalisé
  });

  it("chauffeur non validé : refus 403 avec code et message exploitables, fiche inchangée", async () => {
    const d = await mkDriver({ status: "pending", availability: "offline" });
    const err = await fail(setAv(d.token, "online"));
    expect(err.status).toBe(403);
    expect(typeof err.code).toBe("string");
    expect(err.message.length).toBeGreaterThan(0);
    expect(apiErrorMessage(err)).not.toMatch(/Missing|permission|undefined/i);
    expect((await db().collection("drivers").doc(d.uid).get()).data()?.availability).toBe("offline");
  });

  it("jeton absent ou invalide : 401 ; valeur invalide : 400", async () => {
    const d = await mkDriver();
    expect((await fail(setAv("faux", "online"))).status).toBe(401);
    expect((await fail(setAv(d.token, "ONLINE"))).status).toBe(400);
  });

  it("accepter hors service est refusé même si l'appli le tente (DRIVER_OFFLINE), puis réussit après « en service »", async () => {
    const d = await mkDriver({ availability: "offline" });
    await seedWaiting("c1");
    expect((await fail(call("accept", d.token, { bookingId: "c1" }))).code).toBe("DRIVER_OFFLINE");
    await setAv(d.token, "online");
    expect(await call("accept", d.token, { bookingId: "c1" })).toEqual({ status: "assigned" });
  });
});
