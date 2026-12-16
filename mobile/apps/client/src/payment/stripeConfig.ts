// Clé publiable Stripe (configuration publique, jamais un secret). Lue telle quelle : Expo remplace
// `process.env.EXPO_PUBLIC_*` à la compilation. Le contrôle pk_live / variante est fait au lancement (app/_layout.tsx).
export const STRIPE_PUBLISHABLE_KEY: string = (process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "").trim();
