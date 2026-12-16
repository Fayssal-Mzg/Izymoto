// Adresses du site ouvertes depuis l'appli (M4b1). Fonctions pures. La base vient de la configuration
// publique (EXPO_PUBLIC_API_BASE_URL) : https://izymoto.com en production, le serveur de staging sinon.

export type SitePath = "/reserver" | "/politique-de-confidentialite";

// Renvoie l'adresse complète, ou null si la base n'est pas une adresse https simple (jamais d'ouverture à l'aveugle).
export function siteUrl(base: string | undefined, path: SitePath): string | null {
  const value = (base ?? "").trim().replace(/\/+$/, "");
  return /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(value) ? `${value}${path}` : null;
}
