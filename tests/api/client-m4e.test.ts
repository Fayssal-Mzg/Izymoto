// Lot M4e : note du chauffeur sur la fiche de course (D-036) et vue publique JSON du trajet partagé.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Timestamp } from "firebase-admin/firestore";

vi.mock("@/lib/stripe-server", () => ({ stripe: {} }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn() }; } }));

import { GET as detailRoute } from "@/app/api/client/rides/[id]/route";
import { POST as shareRoute } from "@/app/api/client/rides/[id]/share/route";
import { GET as vueRoute } from "@/app/t/[token]/vue/route";
import { jsonRequest, resetEmulators } from "./helpers";
import { db, mkClient, seedBooking, seedDriver, type TestClient } from "./client-helpers";

const MIN = 60_000;
const ts = (ms: number) => Timestamp.fromMillis(ms);

beforeEach(async () => {
  await resetEmulators();
});

async function assigned(c: TestClient, id = "card_pi_a", over: Record<string, unknown> = {}) {
  await seedBooking(id, {
    userId: c.uid, driverId: "drv1", status: "assigned", driverAcceptedAt: ts(Date.now() - MIN), driverEnRouteAt: ts(Date.now()), rideKind: "immediate",
    reservationDate: ts(Date.now() + 15 * MIN), createdAt: ts(Date.now() - 2 * MIN), name: "Marie Secrète", phone: "+33600001111", notes: "code 4321",
    departCoords: { lat: 48.8111, lng: 2.3111 }, trackingOpensAt: ts(Date.now() - MIN), ...over,
  });
}
const detail = async (c: TestClient, id = "card_pi_a") =>
  (await detailRoute(jsonRequest("/api/client/x", { token: c.token, method: "GET" }), { params: { id } })).json();

describe("fiche chauffeur : note publiée (D-036)", () => {
  it("note affichée à partir de 10 notes (moyenne à 0,1, nombre à la dizaine), sinon absente", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1", { rating: { average: 4.8, count: 10, windowSize: 50 } });
    await assigned(c);
    expect((await detail(c)).driver.rating).toEqual({ average: 4.8, count: 10 });
    await db().collection("drivers").doc("drv1").update({ rating: { average: 4.84, count: 27, windowSize: 50 } });
    expect((await detail(c)).driver.rating).toEqual({ average: 4.8, count: 20 });
    for (const rating of [{ average: 4.8, count: 0 }, { average: 4.8, count: 9 }, { average: 7, count: 20 }, { average: "x", count: 20 }, null, "n"]) {
      await db().collection("drivers").doc("drv1").update({ rating });
      const j = await detail(c);
      expect(j.driver, JSON.stringify(rating)).not.toHaveProperty("rating");
    }
  });
  it("la note ne fait fuiter ni les notes individuelles ni les identifiants", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1", { rating: { average: 4.8, count: 10, windowSize: 50, updatedAt: Timestamp.now() } });
    await assigned(c);
    const text = JSON.stringify(await detail(c));
    expect(text).not.toContain("windowSize");
    expect(text).not.toContain("updatedAt");
    expect(text).not.toContain("drv1");
  });
});

describe("GET /t/{jeton}/vue : vue publique JSON", () => {
  const vue = (token: string) => vueRoute(new Request(`http://x/t/${token}/vue`), { params: { token } });
  async function share(c: TestClient) {
    const res = await shareRoute(jsonRequest("/x", { token: c.token, body: {} }), { params: { id: "card_pi_a" } });
    return (await res.json()).token as string;
  }

  it("lien vivant : étape, chauffeur, moto, plaque ; en-têtes sans cache ni indexation", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    await assigned(c);
    const token = await share(c);
    const res = await vue(token);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    const j = await res.json();
    expect(j.view).toMatchObject({ driverFirstName: "Karim", moto: { model: "Gold Wing", plate: "AB-123-CD" } });
    expect(typeof j.view.stepLabel).toBe("string");
  });
  it("aucune donnée personnelle, aucune adresse, aucune coordonnée, aucun identifiant", async () => {
    const c = await mkClient("c", { displayName: "Marie Secrète" });
    await seedDriver("drv1");
    await assigned(c, "card_pi_a", { reservationId: "CMD-ZZZ", paymentId: "pi_pg", depart: "3 Impasse Cachée, 75001 Paris", arrivee: "9 Rue Privée, 94390 Orly" });
    const text = JSON.stringify(await (await vue(await share(c))).json());
    for (const leak of ["Marie", "Secrète", "+33600001111", c.email, c.uid, "4321", "CMD-ZZZ", "pi_pg", "Impasse", "Rue Privée", "48.8111", "Bensalah", "+33698765432", "drv1", "card_pi_a"]) {
      expect(text, leak).not.toContain(leak);
    }
  });
  it("jeton inconnu, malformé ou course terminée : 404 neutre identique", async () => {
    const c = await mkClient("c");
    await seedDriver("drv1");
    await assigned(c);
    const token = await share(c);
    const unknown = await vue("a".repeat(43));
    expect(unknown.status).toBe(404);
    const body = await unknown.json();
    for (const t of ["x", "../x", "a".repeat(44), "é".repeat(43), "<script>", ""]) {
      const r = await vue(t);
      expect(r.status, t).toBe(404);
      expect(await r.json(), t).toEqual(body);
    }
    await db().collection("bookings").doc("card_pi_a").update({ status: "completed" });
    const dead = await vue(token);
    expect(dead.status).toBe(404);
    expect(await dead.json()).toEqual(body);
  });
});
