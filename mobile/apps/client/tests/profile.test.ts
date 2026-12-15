import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { siteUrl } from "../src/links";
import {
  CREATE_ALLOWED_KEYS,
  UPDATE_ALLOWED_KEYS,
  buildNewProfile,
  buildProfileUpdate,
  joinName,
  resolveClientGate,
  splitName,
  validateNamePart,
} from "../src/profile";

// Les listes blanches sont relues dans firestore.rules (bloc `match /users/{uid}`) : si les règles changent,
// ces tests échouent et la forme du profil doit être revue.
const rules = readFileSync(resolve(__dirname, "../../../../firestore.rules"), "utf8");
const usersBlock = rules.slice(rules.indexOf("match /users/{uid}"));
const listAfter = (marker: string): string[] => {
  const from = usersBlock.indexOf(marker);
  const open = usersBlock.indexOf("[", from);
  const close = usersBlock.indexOf("]", open);
  return [...usersBlock.slice(open, close).matchAll(/'([A-Za-z]+)'/g)].map((m) => m[1] as string);
};
const rulesCreateKeys = listAfter("keys().hasOnly");
const rulesUpdateKeys = listAfter("affectedKeys().hasOnly");

const STAMP = { __stamp: true };
const input = { uid: "u1", email: "a@b.fr", displayName: "Ada Lovelace", photoURL: null, phoneNumber: "+33612345678" };

describe("profil client créé (users/{uid})", () => {
  const profile = buildNewProfile(input, STAMP);

  it("les listes blanches du code sont celles des règles Firestore", () => {
    expect(rulesCreateKeys.length).toBeGreaterThan(5);
    expect([...CREATE_ALLOWED_KEYS].sort()).toEqual([...rulesCreateKeys].sort());
    // `role` est autorisé par les règles en mise à jour (bascule client -> chauffeur) mais l'appli ne le touche jamais.
    expect([...UPDATE_ALLOWED_KEYS, "role"].sort()).toEqual([...rulesUpdateKeys].sort());
  });

  it("clés incluses dans la liste blanche de création", () => {
    for (const key of Object.keys(profile)) expect(rulesCreateKeys).toContain(key);
  });

  it("role client, isAdmin false, uid, horodatages serveur", () => {
    expect(profile.role).toBe("client");
    expect(profile.isAdmin).toBe(false);
    expect(profile.uid).toBe("u1");
    expect(profile.createdAt).toBe(STAMP);
    expect(profile.lastLogin).toBe(STAMP);
    expect(profile.phoneNumber).toBe("+33612345678");
  });

  it("aucune clé réservée au serveur (entreprise, vérification)", () => {
    for (const key of ["companyId", "companyRole", "phoneVerified", "walletBalance"]) expect(Object.keys(profile)).not.toContain(key);
  });

  it("aucune valeur undefined (refusée par Firestore)", () => {
    expect(Object.values(profile).some((v) => v === undefined)).toBe(false);
  });
});

describe("mise à jour du profil", () => {
  it("téléphone seul : clés autorisées, ni role ni isAdmin", () => {
    const update = buildProfileUpdate({ phoneNumber: "+33712345678" }, STAMP);
    expect(Object.keys(update).sort()).toEqual(["phoneNumber", "updatedAt"]);
    for (const key of Object.keys(update)) expect(rulesUpdateKeys).toContain(key);
  });
  it("avec le nom : clés autorisées seulement", () => {
    const update = buildProfileUpdate({ phoneNumber: "+33712345678", displayName: "Ada L" }, STAMP);
    for (const key of Object.keys(update)) expect(rulesUpdateKeys).toContain(key);
    expect(Object.keys(update)).not.toContain("role");
    expect(Object.keys(update)).not.toContain("isAdmin");
  });
});

describe("compte chauffeur ou admin refusé (D-003)", () => {
  it("role driver SEUL n'exclut plus (D-030) : seule la fiche drivers/{uid} décide", () => {
    expect(resolveClientGate({ role: "driver", displayName: "X", phoneNumber: "+33612345678" }).kind).toBe("active");
  });
  it("isAdmin vrai, même avec role client", () => {
    expect(resolveClientGate({ role: "client", isAdmin: true, displayName: "X", phoneNumber: "+33612345678" })).toEqual({ kind: "not-client", reason: "admin" });
  });
  it("rôle inconnu", () => {
    expect(resolveClientGate({ role: "superuser" })).toEqual({ kind: "not-client", reason: "other" });
    expect(resolveClientGate({ role: 7 })).toEqual({ kind: "not-client", reason: "other" });
  });
  it("isAdmin non booléen (ex. « true ») : exclu par prudence", () => {
    expect(resolveClientGate({ role: "client", isAdmin: "true", displayName: "X", phoneNumber: "+33612345678" })).toEqual({ kind: "not-client", reason: "admin" });
  });
  it("fiche drivers/{uid} active, en attente ou suspendue : exclu, même avec un profil client complet ou absent", () => {
    const profile = { role: "client", displayName: "X", phoneNumber: "+33612345678" };
    for (const status of ["active", "pending", "suspended"]) {
      expect(resolveClientGate(profile, { status }), status).toEqual({ kind: "not-client", reason: "driver" });
      expect(resolveClientGate(undefined, { status }), status).toEqual({ kind: "not-client", reason: "driver" });
      expect(resolveClientGate({ ...profile, role: "driver" }, { status }), status).toEqual({ kind: "not-client", reason: "driver" });
    }
  });
  it("statut inconnu, absent, mal typé ou fiche vide : exclu par prudence", () => {
    const profile = { role: "client", displayName: "X", phoneNumber: "+33612345678" };
    for (const doc of [{}, { status: "approved" }, { status: "Rejected" }, { status: " rejected" }, { status: "" }, { status: null }, { status: 1 }, { status: ["rejected"] }]) {
      expect(resolveClientGate(profile, doc), JSON.stringify(doc)).toEqual({ kind: "not-client", reason: "driver" });
    }
  });
  it("candidat refusé ou fiche supprimée : peut devenir client, même avec users.role = driver", () => {
    for (const status of ["rejected", "deleted"]) {
      expect(resolveClientGate({ role: "driver", displayName: "X", phoneNumber: "+33612345678" }, { status }).kind, status).toBe("active");
      expect(resolveClientGate({ role: "driver" }, { status }), status).toMatchObject({ kind: "needs-profile", exists: true });
      expect(resolveClientGate(undefined, { status }), status).toMatchObject({ kind: "needs-profile", exists: false });
    }
  });
  it("fiche absente : client, même avec users.role = driver ; admin reste exclu quoi que dise la fiche", () => {
    expect(resolveClientGate({ role: "driver", displayName: "X", phoneNumber: "+33612345678" }, undefined).kind).toBe("active");
    expect(resolveClientGate({ role: "client", displayName: "X", phoneNumber: "+33612345678" }, null).kind).toBe("active");
    expect(resolveClientGate({ role: "driver", isAdmin: true }, { status: "rejected" })).toEqual({ kind: "not-client", reason: "admin" });
  });
});

describe("situation du profil client", () => {
  it("document absent : à créer", () => {
    expect(resolveClientGate(undefined)).toMatchObject({ kind: "needs-profile", exists: false });
    expect(resolveClientGate(null)).toMatchObject({ kind: "needs-profile", exists: false });
  });
  it("rôle absent = client ; profil complet : actif", () => {
    expect(resolveClientGate({ displayName: "Ada L", phoneNumber: "+33612345678" })).toMatchObject({ kind: "active" });
  });
  it("profil créé sur le site sans nom ou sans téléphone : à compléter, sans écraser l'existant", () => {
    expect(resolveClientGate({ role: "client", email: "a@b.fr" })).toMatchObject({ kind: "needs-profile", exists: true });
    expect(resolveClientGate({ role: "client", displayName: "Ada L" })).toMatchObject({ kind: "needs-profile", exists: true, displayName: "Ada L" });
    expect(resolveClientGate({ role: "client", phoneNumber: "06 12 34 56 78" })).toMatchObject({ kind: "needs-profile", phoneNumber: "06 12 34 56 78" });
  });
});

describe("prénom et nom", () => {
  it("valides", () => {
    expect(joinName("  Jean-Pierre ", "O'Neil")).toBe("Jean-Pierre O'Neil");
    expect(joinName("Éloïse", "de   la Tour")).toBe("Éloïse de la Tour");
  });
  it("refusés", () => {
    for (const bad of ["", "   ", "<script>", "12", "a".repeat(51), "-Jean", null, 5]) expect(validateNamePart(bad)).toBeNull();
    expect(joinName("Ada", "")).toBeNull();
  });
  it("préremplissage", () => {
    expect(splitName("Ada Lovelace King")).toEqual({ firstName: "Ada", lastName: "Lovelace King" });
    expect(splitName(null)).toEqual({ firstName: "", lastName: "" });
  });
});

describe("adresses du site", () => {
  it("base https seulement", () => {
    expect(siteUrl("https://izymoto.com", "/reserver")).toBe("https://izymoto.com/reserver");
    expect(siteUrl("https://izymoto-staging.vercel.app/", "/politique-de-confidentialite")).toBe("https://izymoto-staging.vercel.app/politique-de-confidentialite");
    for (const bad of [undefined, "", "http://izymoto.com", "javascript:alert(1)", "https://izymoto.com/x", "https://a.b@evil.test"]) {
      expect(siteUrl(bad, "/reserver"), String(bad)).toBeNull();
    }
  });
});
