// Erreurs de l'API Client v1 (docs/api/client-v1.md, §1) : classe d'erreur typée et messages courts en français.
// Aucun jeton, corps de requête ni adresse n'entre dans une erreur ni dans un message.

export class ClientApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra: Record<string, unknown> = {},
    public readonly retryAfterSeconds?: number
  ) {
    super(message);
    this.name = "ClientApiError";
  }
}

const MESSAGES: Record<string, string> = {
  not_client: "Ce compte ne peut pas commander dans l'appli Client.",
  unauthenticated: "Votre session a expiré. Reconnectez-vous.",
  maps_unavailable: "Recherche d'adresse indisponible, réessayez.",
  daily_limit: "Limite de recherches atteinte pour aujourd'hui. Réessayez demain.",
  payment_unavailable: "Paiement indisponible pour le moment. Réessayez plus tard.",
  phone_not_verified: "Vérifiez votre numéro de téléphone pour commander.",
  maps_failed: "La recherche d'adresse est indisponible pour le moment. Réessayez dans un instant.",
  routes_unavailable: "Le calcul de l'itinéraire est indisponible pour le moment. Réessayez dans un instant.",
  routes_failed: "Le calcul de l'itinéraire est indisponible pour le moment. Réessayez dans un instant.",
  place_not_found: "Adresse introuvable. Essayez une autre adresse.",
  out_of_area: "Cette position est hors Île-de-France : saisissez votre départ.",
  invalid_address: "Adresse invalide. Choisissez une adresse dans la liste.",
  address_incomplete: "Adresse incomplète : il manque le code postal.",
  address_mismatch: "L'adresse et sa position ne correspondent pas. Choisissez-la de nouveau.",
  same_address: "Le départ et l'arrivée sont identiques.",
  distance_invalid: "Ce trajet est trop long pour une commande dans l'appli.",
  invalid_date: "Date invalide.",
  date_in_past: "Cette date est déjà passée.",
  date_too_soon: "Départ trop proche : choisissez « Maintenant ».",
  date_too_far: "Cette date est trop lointaine (un an au plus).",
  quote_expired: "Le prix a expiré. Nous le recalculons.",
  price_changed: "Le prix a changé. Vérifiez le nouveau montant.",
  quote_used: "Cette proposition a déjà été utilisée. Nous la recalculons.",
  quote_not_found: "Cette proposition n'existe plus. Nous la recalculons.",
  quote_requires_devis: "Ce trajet nécessite un devis.",
  already_authorized: "Le paiement de cette course est déjà autorisé.",
  phone_required: "Ajoutez votre numéro de téléphone dans Compte pour commander.",
  limit_reached: "Vous avez atteint le nombre maximal de lieux enregistrés.",
  payment_provider_failed: "Le paiement est indisponible pour le moment. Réessayez dans un instant.",
  server_error: "Service momentanément indisponible. Réessayez dans un instant.",
  timeout: "Le serveur met trop de temps à répondre. Réessayez.",
  network: "Connexion impossible. Vérifiez votre réseau et réessayez.",
  invalid_response: "Réponse inattendue du serveur. Réessayez dans un instant.",
};

export const GENERIC_ERROR = "La requête n'a pas pu aboutir. Réessayez dans un instant.";

/** Message affichable pour toute erreur levée par le client API (ou autre). */
export function describeApiError(error: unknown): string {
  if (!(error instanceof ClientApiError)) return GENERIC_ERROR;
  if (error.code === "daily_limit") return MESSAGES.daily_limit as string;
  if (error.code === "rate_limited" || error.status === 429) {
    const wait = error.retryAfterSeconds;
    return wait && wait > 0 ? `Trop de demandes. Réessayez dans ${Math.ceil(wait)} s.` : "Trop de demandes. Réessayez dans un instant.";
  }
  // Code venu du serveur : lecture des seules clés propres (« constructor », « toString » ne sont pas des messages).
  if (Object.prototype.hasOwnProperty.call(MESSAGES, error.code)) return MESSAGES[error.code] as string;
  if (error.status >= 500) return MESSAGES.server_error as string;
  // Le serveur renvoie un message français affichable (contrat §1) ; borné par prudence.
  return error.message && error.message.length <= 200 ? error.message : GENERIC_ERROR;
}

/** Le devis doit être refait (expiré, prix changé, déjà utilisé, introuvable). */
export function isStaleQuoteError(error: unknown): boolean {
  return error instanceof ClientApiError && ["quote_expired", "price_changed", "quote_used", "quote_not_found"].includes(error.code);
}

export function isAuthError(error: unknown): boolean {
  return error instanceof ClientApiError && (error.status === 401 || error.code === "unauthenticated" || error.code === "not_client");
}
