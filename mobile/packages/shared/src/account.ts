import type { User } from "firebase/auth";
import { apiPost } from "./apiClient";
import { apiBaseUrlRaw } from "./config";

// Suppression du compte : route serveur existante, connexion de moins de 5 minutes exigée
// (l'écran fait d'abord `reauthenticate`). Le compte est celui du jeton : aucun identifiant
// dans le corps. `appleRevocation` est une information de journal seulement.
export async function deleteAccountOnServer(user: User, appleRevocation?: "ok" | "failed"): Promise<void> {
  const idToken = await user.getIdToken(true);
  await apiPost(apiBaseUrlRaw ?? "", "/api/account/delete", idToken, appleRevocation ? { appleRevocation } : undefined);
}
