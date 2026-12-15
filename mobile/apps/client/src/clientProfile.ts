import type { User } from "firebase/auth";
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import { getFirebaseDb } from "@izymoto/shared";
import { buildNewProfile, buildProfileUpdate, resolveClientGate, type ClientGate } from "./profile";

// Lecture et écriture de `users/{uid}` par le SDK Firestore, dans les limites de `firestore.rules`
// (liste blanche de clés, role client, isAdmin false). Le serveur reste la source de vérité du rôle.

export async function loadClientGate(uid: string): Promise<ClientGate> {
  const snap = await getDoc(doc(getFirebaseDb(), "users", uid));
  return resolveClientGate(snap.exists() ? (snap.data() as Record<string, unknown>) : undefined);
}

// Crée le profil (premier passage) ou le complète (compte créé sur le site sans nom ou sans téléphone).
// Un compte chauffeur ou admin n'arrive jamais ici : l'appli ne l'écrit pas (la porte d'entrée le bloque).
export async function saveClientProfile(user: User, input: { displayName: string; phoneNumber: string }): Promise<void> {
  const ref = doc(getFirebaseDb(), "users", user.uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(
      ref,
      buildNewProfile(
        { uid: user.uid, email: user.email, displayName: input.displayName, photoURL: user.photoURL, phoneNumber: input.phoneNumber },
        serverTimestamp()
      )
    );
    return;
  }
  const gate = resolveClientGate(snap.data() as Record<string, unknown>);
  if (gate.kind === "not-client") throw new Error("Ce compte n'est pas un compte client.");
  await updateDoc(
    ref,
    buildProfileUpdate(
      { phoneNumber: input.phoneNumber, ...(gate.displayName ? {} : { displayName: input.displayName }) },
      serverTimestamp()
    )
  );
}

// Modification du téléphone depuis « Compte » : une seule clé autorisée, plus l'horodatage.
export async function updateClientPhone(uid: string, phoneNumber: string): Promise<void> {
  await updateDoc(doc(getFirebaseDb(), "users", uid), buildProfileUpdate({ phoneNumber }, serverTimestamp()));
}
