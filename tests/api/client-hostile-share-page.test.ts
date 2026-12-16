// Lot M4a (SENSIBLE) — QA hostile : page publique /t/{jeton} (rendu serveur, aucune donnée personnelle).
import { beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { Timestamp } from "firebase-admin/firestore";

vi.mock("@/lib/stripe-server", () => ({ stripe: {} }));
vi.mock("resend", () => ({ Resend: class { emails = { send: vi.fn() }; } }));

import SharedRidePage, { metadata } from "@/app/t/[token]/page";
import { POST as shareRoute } from "@/app/api/client/rides/[id]/share/route";
import { jsonRequest, resetEmulators } from "./helpers";
import { db, mkClient, seedBooking, seedDriver } from "./client-helpers";

// Le composant serveur utilise la transformation JSX classique sous Vitest.
(globalThis as unknown as { React: unknown }).React = React;

beforeEach(async () => {
  await resetEmulators();
});

// Texte et attributs d'un arbre d'éléments React rendu par le composant serveur.
const dump = (el: unknown): string => JSON.stringify(el, (k, v) => (k === "_owner" || k === "_store" ? undefined : v));

describe("page publique de suivi", () => {
  it("jamais indexée, sans referrer ; jeton inconnu ou malformé : message neutre identique", async () => {
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
    expect((metadata as any).referrer).toBe("no-referrer");
    const unknown = dump(await SharedRidePage({ params: { token: "a".repeat(43) } }));
    for (const t of ["x", "", "../x", "a".repeat(44), "é".repeat(43), "<script>"]) {
      expect(dump(await SharedRidePage({ params: { token: t } })), t).toBe(unknown);
    }
    expect(unknown).toContain("Lien indisponible");
  });
  it("lien vivant : étape, chauffeur, moto, plaque ; aucune donnée personnelle ni coordonnée ; mort après la fin", async () => {
    const c = await mkClient("c", { displayName: "Marie Secrète" });
    await seedDriver("drv1");
    await seedBooking("pg", {
      userId: c.uid, driverId: "drv1", status: "assigned", driverAcceptedAt: Timestamp.now(), driverEnRouteAt: Timestamp.now(), name: "Marie Secrète", phone: "+33600001111", email: c.email,
      notes: "code 4321", reservationId: "CMD-ZZZ", paymentId: "pi_pg", depart: "3 Impasse Cachée, 75001 Paris", arrivee: "9 Rue Privée, 94390 Orly",
      departCoords: { lat: 48.8111, lng: 2.3111 }, trackingOpensAt: Timestamp.fromMillis(Date.now() - 60_000),
    });
    const res = await shareRoute(jsonRequest("/x", { token: c.token, body: {} }), { params: { id: "pg" } });
    const { token, url } = await res.json();
    expect(url).toContain(`/t/${token}`);
    const page = dump(await SharedRidePage({ params: { token } }));
    for (const want of ["Karim", "Gold Wing", "AB-123-CD"]) expect(page, want).toContain(want);
    for (const leak of ["Marie", "Secrète", "+33600001111", c.email, c.uid, "4321", "CMD-ZZZ", "pi_pg", "Impasse", "Rue Privée", "48.8111", "Bensalah", "+33698765432", "drv1"]) {
      expect(page, leak).not.toContain(leak);
    }
    await db().collection("bookings").doc("pg").update({ status: "completed" });
    expect(dump(await SharedRidePage({ params: { token } }))).toContain("Lien indisponible");
  });
});
