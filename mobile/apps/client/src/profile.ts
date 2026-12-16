import { normalizePhone } from "./phone";

// Profil client `users/{uid}` (M4b1). Fonctions pures : la forme du document doit rester dans la liste blanche
// de `firestore.rules` (bloc `match /users/{uid}`) et cohérente avec `contexts/AuthContext.tsx` du site.
// Le serveur reste la source de vérité du rôle : l'appli ne crée que `role: "client"` et `isAdmin: false`.

// Clés autorisées à la création par les règles Firestore.
export const CREATE_ALLOWED_KEYS = [
  "uid",
  "email",
  "displayName",
  "photoURL",
  "phoneNumber",
  "role",
  "createdAt",
  "lastLogin",
  "updatedAt",
  "lastModified",
  "isAdmin",
  "pendingReservation",
] as const;

// Clés qu'une mise à jour peut modifier selon les règles Firestore (hors `role`, que l'appli ne touche jamais).
export const UPDATE_ALLOWED_KEYS = [
  "displayName",
  "photoURL",
  "phoneNumber",
  "email",
  "lastLogin",
  "updatedAt",
  "lastModified",
  "pendingReservation",
] as const;

export interface NewProfileInput {
  uid: string;
  email: string | null;
  displayName: string;
  photoURL: string | null;
  phoneNumber: string;
}

// `stamp` : horodatage serveur (serverTimestamp() de Firestore), injecté pour garder ce module pur.
export function buildNewProfile<T>(input: NewProfileInput, stamp: T) {
  return {
    uid: input.uid,
    email: input.email,
    displayName: input.displayName,
    photoURL: input.photoURL,
    phoneNumber: input.phoneNumber,
    role: "client" as const,
    createdAt: stamp,
    lastLogin: stamp,
    isAdmin: false as const,
  };
}

// Mise à jour d'un profil existant (téléphone, et nom s'il manquait) : clés autorisées seulement.
export function buildProfileUpdate<T>(changes: { phoneNumber?: string; displayName?: string }, stamp: T) {
  return {
    ...(changes.phoneNumber !== undefined ? { phoneNumber: changes.phoneNumber } : {}),
    ...(changes.displayName !== undefined ? { displayName: changes.displayName } : {}),
    updatedAt: stamp,
  };
}

// Situation d'un compte dans l'appli Client (D-003 précisé par D-030 : exclus, les admins et les comptes dont la fiche chauffeur est active, en attente ou suspendue).
export type ClientGate =
  | { kind: "needs-profile"; exists: boolean; displayName: string; phoneNumber: string }
  // `phoneVerified` : le serveur a vérifié ce numéro par SMS (M4b2). Lu seulement ; jamais écrit par l'appli.
  | { kind: "active"; displayName: string; phoneNumber: string; phoneVerified: boolean }
  | { kind: "not-client"; reason: "driver" | "admin" | "other" };

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

// Statuts de `drivers/{uid}` qui n'excluent PAS de l'appli Client (D-030, D-003 précisé) : un candidat refusé ou
// une fiche supprimée peut devenir client. Tout autre statut exclut : `active`, `pending`, `suspended`, et, par
// prudence, un statut inconnu, absent, mal typé ou illisible.
const DRIVER_STATUSES_ALLOWED_AS_CLIENT = ["rejected", "deleted"];

// `data` : contenu de `users/{uid}` (undefined si le document n'existe pas). `driverDoc` : contenu de
// `drivers/{uid}` (undefined ou null si la fiche n'existe pas ; un objet, même vide, si elle existe).
// Le champ `users.role` seul n'exclut plus un compte « driver » : un candidat refusé garde souvent `role: driver`
// et les règles l'empêchent de revenir à `client`. Seule la fiche `drivers/{uid}` (et isAdmin) décide.
export function resolveClientGate(
  data: Record<string, unknown> | null | undefined,
  driverDoc?: Record<string, unknown> | null
): ClientGate {
  // Prudence : seules les valeurs `false`, `null` et absente laissent passer ; toute autre valeur (true, "true", 1…) exclut.
  if (data && data.isAdmin !== undefined && data.isAdmin !== null && data.isAdmin !== false) return { kind: "not-client", reason: "admin" };
  if (driverDoc !== undefined && driverDoc !== null) {
    const status = driverDoc.status;
    if (typeof status !== "string" || !DRIVER_STATUSES_ALLOWED_AS_CLIENT.includes(status)) return { kind: "not-client", reason: "driver" };
  }
  if (!data) return { kind: "needs-profile", exists: false, displayName: "", phoneNumber: "" };
  const role = data.role;
  // Rôle absent = client (comme `get('role', 'client')` dans les règles) ; `driver` est toléré ici (voir ci-dessus,
  // la fiche chauffeur a déjà été examinée) ; toute autre valeur est refusée.
  if (role !== undefined && role !== null && role !== "client" && role !== "driver") return { kind: "not-client", reason: "other" };
  const displayName = str(data.displayName);
  const phoneNumber = str(data.phoneNumber);
  const complete = displayName.length > 0 && phoneNumber.replace(/\D/g, "").length >= 8;
  return complete
    ? { kind: "active", displayName, phoneNumber, phoneVerified: isPhoneVerified(data) }
    : { kind: "needs-profile", exists: true, displayName, phoneNumber };
}

// Numéro vérifié par SMS : `phoneVerified` vrai (écrit par le serveur seulement) ET numéro vérifié = numéro du profil.
// Un numéro modifié après coup (site web, ancien profil) n'est plus « vérifié ». Même règle que isPhoneVerifiedProfile
// côté serveur (lib/phone/verification.ts).
export function isPhoneVerified(data: Record<string, unknown>): boolean {
  if (data.phoneVerified !== true) return false;
  const verified = data.phoneVerifiedNumber;
  const current = normalizePhone(data.phoneNumber);
  return typeof verified === "string" && current !== null && verified === current;
}

// Prénom / nom : lettres (accents compris), espaces, apostrophes, points et tirets ; 1 à 50 caractères.
const NAME_RE = /^\p{L}[\p{L}\p{M}' .-]*$/u;

export function validateNamePart(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  return trimmed.length >= 1 && trimmed.length <= 50 && NAME_RE.test(trimmed) ? trimmed : null;
}

export function joinName(firstName: string, lastName: string): string | null {
  const first = validateNamePart(firstName);
  const last = validateNamePart(lastName);
  return first && last ? `${first} ${last}` : null;
}

// Préremplissage depuis un nom complet (Apple / Google) : prénom = premier mot, nom = le reste.
export function splitName(displayName: string | null | undefined): { firstName: string; lastName: string } {
  const parts = (displayName ?? "").trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] ?? "", lastName: parts.slice(1).join(" ") };
}
