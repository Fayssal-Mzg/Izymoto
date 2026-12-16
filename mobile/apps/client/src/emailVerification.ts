import { reload, sendEmailVerification, type User } from "firebase/auth";

// Vérification de l'e-mail (D-030) : non bloquante. Le lien est envoyé à la création d'un compte e-mail / mot de
// passe ; le client peut commander tout de suite. Google et Apple fournissent déjà une adresse vérifiée : rien.

export const RESEND_INTERVAL_MS = 60_000;

/** Nombre de secondes à attendre avant un nouvel envoi (0 = autorisé). Fonction pure. */
export function resendWaitSeconds(lastSentAt: number | undefined, now: number, intervalMs: number = RESEND_INTERVAL_MS): number {
  if (lastSentAt === undefined || !Number.isFinite(lastSentAt)) return 0;
  const remaining = lastSentAt + intervalMs - now;
  // Horloge reculée (lastSentAt dans le futur au-delà de l'intervalle) : on borne l'attente à l'intervalle.
  return remaining <= 0 ? 0 : Math.ceil(Math.min(remaining, intervalMs) / 1000);
}

/** Vrai si l'adresse du compte est celle d'un compte e-mail / mot de passe encore non vérifié. */
export function needsEmailVerification(user: Pick<User, "email" | "emailVerified" | "providerData">): boolean {
  if (!user.email || user.emailVerified) return false;
  return user.providerData.some((p) => p.providerId === "password");
}

// Dernier envoi par compte, en mémoire (limite de renvoi : une fois par minute ; le serveur Firebase limite aussi).
const lastSent = new Map<string, number>();

export type SendVerificationResult = { sent: true } | { sent: false; waitSeconds: number };

/** Envoie le lien de vérification, sauf si un envoi date de moins d'une minute. Les erreurs réseau sont propagées. */
export async function sendVerificationLink(user: User, now: number = Date.now()): Promise<SendVerificationResult> {
  const waitSeconds = resendWaitSeconds(lastSent.get(user.uid), now);
  if (waitSeconds > 0) return { sent: false, waitSeconds };
  lastSent.set(user.uid, now);
  try {
    await sendEmailVerification(user);
  } catch (error) {
    lastSent.delete(user.uid);
    throw error;
  }
  return { sent: true };
}

/** Marque un envoi déjà fait (création du compte) pour que « Renvoyer » respecte la limite. */
export async function sendInitialVerificationLink(user: User): Promise<void> {
  try {
    await sendVerificationLink(user);
  } catch (error) {
    // Non bloquant : le compte est créé, le client peut renvoyer le lien depuis « Compte ».
    console.warn("Envoi du lien de vérification impossible", error);
  }
}

/** Relit l'état de vérification auprès de Firebase (après un clic sur le lien dans l'e-mail). */
export async function refreshEmailVerified(user: User): Promise<boolean> {
  await reload(user);
  return user.emailVerified;
}
