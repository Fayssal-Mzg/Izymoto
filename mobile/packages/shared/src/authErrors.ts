// Messages d'erreur de connexion en français (fonction pure).

export class AuthCancelledError extends Error {
  constructor() {
    super("Connexion annulée");
    this.name = "AuthCancelledError";
  }
}

export function authErrorMessage(error: unknown): string {
  const code = typeof error === "object" && error !== null ? String((error as { code?: unknown }).code ?? "") : "";
  switch (code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
    case "auth/invalid-email":
      return "E-mail ou mot de passe incorrect.";
    case "auth/too-many-requests":
      return "Trop de tentatives. Patientez quelques minutes avant de réessayer.";
    case "auth/network-request-failed":
      return "Connexion impossible : vérifiez votre accès à Internet.";
    case "auth/user-disabled":
      return "Ce compte est désactivé. Contactez contact@izymoto.com.";
    case "auth/account-exists-with-different-credential":
      return "Un compte existe déjà avec cette adresse : connectez-vous avec votre méthode habituelle.";
    case "auth/requires-recent-login":
      return "Pour des raisons de sécurité, reconnectez-vous puis réessayez.";
    default:
      return error instanceof Error && error.name === "ApiError"
        ? error.message
        : "L'opération n'a pas pu aboutir. Réessayez dans un instant.";
  }
}
