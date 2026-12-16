// Retour de l'authentification 3-D Secure vers l'appli (M4d). Reconnaît uniquement les schémas de l'appli Client
// (production et staging) ou le lien de développement Expo, vers l'hôte « stripe-redirect » : aucun autre lien n'est
// concerné. Le lien ne porte aucun droit : il est remis tel quel au SDK Stripe, qui le valide, et ne navigue nulle part.
// Schéma propre à l'appli, donc réutilisable par une autre appli installée : accepté pour la v1 staging ; passage aux
// liens universels prévu en M4e.
const STRIPE_REDIRECT = /^(?:izymoto-client(?:-staging)?:\/\/|exp:\/\/[^/?#]+\/--\/)stripe-redirect(?:[/?#]|$)/i;

export function isStripeRedirect(url: unknown): url is string {
  return typeof url === "string" && url.length <= 2000 && STRIPE_REDIRECT.test(url);
}
