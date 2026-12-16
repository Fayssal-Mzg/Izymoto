// Vérification du téléphone par SMS (M4b2, D-034) : règles pures de l'écran (délai de renvoi, code, messages).
// Les plafonds d'envoi (par numéro, appareil, compte) sont tenus par le serveur ; ici seulement le délai affiché.

/** Délai entre deux envois : le même que celui du serveur (lib/phone/verification.ts, RESEND_DELAY_SECONDS). */
export const RESEND_DELAY_SECONDS = 60;
export const CODE_LENGTH = 6;

/** Chiffres du code saisi (espaces et tirets ignorés), tronqués à 6. */
export function normalizeCode(input: string): string {
  return input.replace(/\D/g, "").slice(0, CODE_LENGTH);
}

export const isCompleteCode = (code: string): boolean => new RegExp(`^\\d{${CODE_LENGTH}}$`).test(code);

/** Secondes avant de pouvoir demander un nouveau code (0 = possible). */
export function resendWaitSeconds(sentAt: number | null, now: number, delay = RESEND_DELAY_SECONDS): number {
  if (sentAt === null) return 0;
  const left = Math.ceil((sentAt + delay * 1000 - now) / 1000);
  return left > 0 ? Math.min(left, delay) : 0;
}

// Message volontairement neutre : il ne révèle pas qu'un numéro appartient à un autre compte.
const ALREADY_USED = "Impossible de vérifier ce numéro. Essayez un autre numéro ou contactez-nous.";

// Codes d'erreur Firebase Authentication (SDK natif et SDK JavaScript) -> message court.
const AUTH_MESSAGES: Record<string, string> = {
  "auth/invalid-verification-code": "Code incorrect. Vérifiez le SMS reçu.",
  "auth/invalid-verification-id": "Cette demande a expiré. Renvoyez un code.",
  "auth/code-expired": "Ce code a expiré. Renvoyez un code.",
  "auth/session-expired": "Ce code a expiré. Renvoyez un code.",
  "auth/missing-verification-code": "Saisissez le code reçu par SMS.",
  "auth/invalid-phone-number": "Numéro de téléphone invalide.",
  "auth/missing-phone-number": "Saisissez votre numéro de téléphone.",
  "auth/credential-already-in-use": ALREADY_USED,
  "auth/account-exists-with-different-credential": ALREADY_USED,
  "auth/phone-number-already-exists": ALREADY_USED,
  "auth/too-many-requests": "Trop de tentatives. Patientez quelques minutes avant de réessayer.",
  "auth/quota-exceeded": "Les SMS sont momentanément indisponibles. Réessayez plus tard.",
  "auth/operation-not-allowed": "Les SMS ne sont pas disponibles pour ce numéro.",
  "auth/captcha-check-failed": "Vérification de sécurité échouée. Réessayez.",
  "auth/app-not-authorized": "Cette version de l'appli ne peut pas envoyer de SMS pour le moment.",
  "auth/missing-client-identifier": "Vérification de sécurité impossible sur cet appareil. Réessayez.",
  "auth/network-request-failed": "Connexion impossible. Vérifiez votre réseau et réessayez.",
  "auth/requires-recent-login": "Pour changer de numéro, reconnectez-vous puis réessayez.",
  "auth/user-token-expired": "Votre session a expiré. Reconnectez-vous.",
  "auth/user-disabled": "Ce compte est désactivé.",
};

export const SMS_GENERIC_ERROR = "La vérification n'a pas pu aboutir. Réessayez dans un instant.";

/** Message pour une erreur Firebase Authentication (lecture du seul champ `code`, jamais du message technique). */
export function describeSmsAuthError(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: unknown }).code : undefined;
  if (typeof code === "string" && Object.prototype.hasOwnProperty.call(AUTH_MESSAGES, code)) return AUTH_MESSAGES[code] as string;
  return SMS_GENERIC_ERROR;
}

/** Le numéro appartient à un autre compte (erreur de rattachement). */
export function isNumberInUseError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? (error as { code?: unknown }).code : undefined;
  return code === "auth/credential-already-in-use" || code === "auth/account-exists-with-different-credential" || code === "auth/phone-number-already-exists";
}

const SERVER_MESSAGES: Record<string, string> = {
  invalid_phone: "Numéro de téléphone invalide. Saisissez-le avec son indicatif.",
  country_not_allowed: "La vérification par SMS n'est pas disponible pour ce pays.",
  resend_too_soon: "Patientez avant de redemander un code.",
  number_hourly_limit: "Trop de codes demandés pour ce numéro. Réessayez plus tard.",
  number_daily_limit: "Trop de codes demandés pour ce numéro aujourd'hui. Réessayez demain.",
  device_daily_limit: "Trop de codes demandés depuis cet appareil aujourd'hui. Réessayez demain.",
  account_daily_limit: "Trop de codes demandés pour ce compte aujourd'hui. Réessayez demain.",
  ip_daily_limit: "Trop de codes demandés depuis ce réseau aujourd'hui. Réessayez demain.",
  global_daily_limit: "La vérification par SMS est très sollicitée. Réessayez demain.",
  service_unavailable: "Service momentanément indisponible. Réessayez dans un instant.",
  phone_not_verified: "Le numéro n'a pas pu être confirmé. Recommencez la vérification.",
  not_authorized: "Vérification non autorisée. Demandez un nouveau code.",
  profile_required: "Complétez d'abord votre profil.",
  not_client: "Ce compte ne peut pas utiliser l'appli Client.",
  unauthenticated: "Votre session a expiré. Reconnectez-vous.",
  server_error: "Service momentanément indisponible. Réessayez dans un instant.",
  timeout: "Le serveur met trop de temps à répondre. Réessayez.",
  network: "Connexion impossible. Vérifiez votre réseau et réessayez.",
};

/** Message pour une erreur des routes /api/client/phone/* (champs `code`, `status`, `retryAfterSeconds`). */
export function describeServerPhoneError(error: { code?: unknown; status?: unknown; retryAfterSeconds?: unknown } | null | undefined): string {
  const code = typeof error?.code === "string" ? error.code : "";
  const wait = typeof error?.retryAfterSeconds === "number" && error.retryAfterSeconds > 0 ? Math.ceil(error.retryAfterSeconds) : 0;
  if (code === "resend_too_soon" && wait) return `Patientez ${wait} s avant de redemander un code.`;
  if (Object.prototype.hasOwnProperty.call(SERVER_MESSAGES, code)) return SERVER_MESSAGES[code] as string;
  if (error?.status === 429) return "Trop de demandes. Réessayez plus tard.";
  if (typeof error?.status === "number" && error.status >= 500) return SERVER_MESSAGES.server_error as string;
  return SMS_GENERIC_ERROR;
}
