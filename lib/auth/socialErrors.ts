// Messages français des erreurs de connexion Google / Apple.
// Retourne null quand l'utilisateur a simplement fermé ou annulé la fenêtre (rien à afficher).
export function socialSignInErrorMessage(err: unknown, providerLabel: "Google" | "Apple"): string | null {
  const code = (err as { code?: string } | null)?.code;
  switch (code) {
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
    case "auth/user-cancelled":
      return null;
    case "auth/account-exists-with-different-credential":
      return "Un compte existe déjà avec cette adresse : connectez-vous avec votre méthode habituelle.";
    case "auth/popup-blocked":
      return "La fenêtre de connexion a été bloquée par votre navigateur. Autorisez les fenêtres pop-up puis réessayez.";
    default:
      return `Échec de la connexion avec ${providerLabel}.`;
  }
}
