import type { User } from "firebase/auth";
import { doc, getDoc, runTransaction, serverTimestamp, updateDoc } from "firebase/firestore";
import { getFirebaseDb } from "@izymoto/shared";
import { buildNewProfile, buildProfileUpdate, resolveClientGate, type ClientGate } from "./profile";

// Lecture et écriture de `users/{uid}` par le SDK Firestore, dans les limites de `firestore.rules`
// (liste blanche de clés, role client, isAdmin false). Le serveur reste la source de vérité du rôle.

export class NotClientError extends Error {
  constructor() {
    super("Ce compte n'est pas un compte client.");
    this.name = "NotClientError";
  }
}

// Contenu de la fiche chauffeur : undefined si elle n'existe pas, objet (même vide) si elle existe.
function driverDocOf(snap: { exists(): boolean; data(): unknown }): Record<string, unknown> | undefined {
  if (!snap.exists()) return undefined;
  const data = snap.data();
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
}

// Situation du compte (D-003) : `users/{uid}` ET `drivers/{uid}` (lecture de soi-même autorisée par les règles).
// Une erreur de lecture (réseau, droits) est propagée : jamais de décision ni de création sur une lecture incertaine.
export async function loadClientGate(uid: string): Promise<ClientGate> {
  const db = getFirebaseDb();
  const [userSnap, driverSnap] = await Promise.all([getDoc(doc(db, "users", uid)), getDoc(doc(db, "drivers", uid))]);
  return resolveClientGate(userSnap.exists() ? (userSnap.data() as Record<string, unknown>) : undefined, driverDocOf(driverSnap));
}

// Crée le profil (premier passage) ou le complète (compte créé sur le site sans nom ou sans téléphone), dans une
// transaction : lecture puis création si absent, sinon mise à jour limitée ; une course entre deux appareils est
// rejouée proprement. Un compte chauffeur ou admin n'est jamais écrit.
export async function saveClientProfile(user: User, input: { displayName: string; phoneNumber: string }): Promise<void> {
  const db = getFirebaseDb();
  const ref = doc(db, "users", user.uid);
  const driverRef = doc(db, "drivers", user.uid);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const driverSnap = await tx.get(driverRef);
    const gate = resolveClientGate(snap.exists() ? (snap.data() as Record<string, unknown>) : undefined, driverDocOf(driverSnap));
    if (gate.kind === "not-client") throw new NotClientError();
    if (!snap.exists()) {
      tx.set(
        ref,
        buildNewProfile(
          { uid: user.uid, email: user.email, displayName: input.displayName, photoURL: user.photoURL, phoneNumber: input.phoneNumber },
          serverTimestamp()
        )
      );
      return;
    }
    tx.update(
      ref,
      buildProfileUpdate({ phoneNumber: input.phoneNumber, ...(gate.displayName ? {} : { displayName: input.displayName }) }, serverTimestamp())
    );
  });
}

// Modification du téléphone depuis « Compte » : une seule clé autorisée, plus l'horodatage.
export async function updateClientPhone(uid: string, phoneNumber: string): Promise<void> {
  await updateDoc(doc(getFirebaseDb(), "users", uid), buildProfileUpdate({ phoneNumber }, serverTimestamp()));
}
