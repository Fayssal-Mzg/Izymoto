// Preuve de possession du jeton de notification (lot 2.5 / D-022, partie appli du lot M3).
// Fonctions pures, sans accès au réseau.
//
// Quand /api/push/register répond 202, le serveur envoie au téléphone un défi
// (`data = { type: "push_verify", challenge }`). L'appli ne renvoie un défi à
// /api/push/verify QUE si elle vient de recevoir elle-même ce 202 pour ce jeton : une
// notification isolée n'a jamais d'effet. Le défi est à usage unique, valable 10 minutes.

export const PUSH_VERIFY_TYPE = "push_verify";
// Fenêtre d'attente de l'appli (un peu plus courte que les 10 minutes du serveur).
export const VERIFY_WINDOW_MS = 9 * 60_000;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export function notificationType(data: unknown): string | null {
  if (typeof data !== "object" || data === null) return null;
  const type = (data as { type?: unknown }).type;
  return typeof type === "string" ? type : null;
}

export const isPushVerify = (data: unknown): boolean => notificationType(data) === PUSH_VERIFY_TYPE;

// Défi lu dans une notification `push_verify` (null si autre type ou forme invalide).
export function readChallenge(data: unknown): string | null {
  if (!isPushVerify(data)) return null;
  const challenge = (data as { challenge?: unknown }).challenge;
  return typeof challenge === "string" && CHALLENGE_RE.test(challenge) ? challenge : null;
}

// Suivi des vérifications attendues : un jeton à la fois (celui de cet appareil).
export function createVerificationTracker(now: () => number = Date.now) {
  let pending: { token: string; uid: string; at: number } | null = null;
  return {
    // L'appli vient de recevoir un 202 pour ce jeton, avec le compte `uid`.
    expect(token: string, uid: string): void {
      pending = { token, uid, at: now() };
    },
    // Une vérification récente est-elle attendue ?
    isWaiting(): boolean {
      return pending !== null && now() - pending.at <= VERIFY_WINDOW_MS;
    },
    // Notification reçue : renvoie { token, challenge } à envoyer à /api/push/verify, ou null.
    // L'attente est liée au compte qui a reçu le 202 : un autre compte (`uid` courant) n'en hérite pas.
    // Elle est consommée : un même 202 ne sert qu'une fois.
    consume(data: unknown, uid: string): { token: string; challenge: string } | null {
      const challenge = readChallenge(data);
      const current = pending;
      if (!challenge || !current) return null;
      if (!uid || current.uid !== uid) {
        pending = null;
        return null;
      }
      if (now() - current.at > VERIFY_WINDOW_MS) {
        pending = null;
        return null;
      }
      pending = null;
      return { token: current.token, challenge };
    },
    clear(): void {
      pending = null;
    },
  };
}

// Réenregistrement au retour au premier plan : au plus une fois par intervalle.
export function shouldResync(lastAt: number | null, now: number, minGapMs: number): boolean {
  return lastAt === null || now - lastAt >= minGapMs;
}
