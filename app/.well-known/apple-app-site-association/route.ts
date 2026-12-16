// Liens universels iOS (lot M1a). Servi en 200 application/json, sans redirection.
// APPLE_TEAM_ID (non secret) : tant qu'il est absent ou invalide, le fichier est valide mais vide.
export const dynamic = "force-dynamic";

const BUNDLE_ID = "com.izymoto.chauffeur";
// Appli Client (lot M4e, D-033) : liens de partage /t/{jeton} uniquement (même APPLE_TEAM_ID).
// Seule l'appli de l'environnement courant est listée (production : com.izymoto.client, sinon staging).
const clientBundleIds = () => (process.env.VERCEL_ENV === "production" ? ["com.izymoto.client"] : ["com.izymoto.client.staging"]);

export function GET() {
  const teamId = (process.env.APPLE_TEAM_ID ?? "").trim().toUpperCase();
  const apps = /^[A-Z0-9]{10}$/.test(teamId) ? [`${teamId}.${BUNDLE_ID}`] : [];

  const body = {
    applinks: {
      details: apps.length
        ? [
            {
              appIDs: apps,
              components: [
                // L'exclusion passe en premier : l'inscription chauffeur reste sur le site.
                { "/": "/chauffeur/inscription*", exclude: true, comment: "Inscription chauffeur : reste sur le web" },
                { "/": "/chauffeur" },
                // Mêmes chemins que les intent filters Android (mobile/apps/chauffeur/app.config.ts).
                { "/": "/chauffeur/courses*" },
                { "/": "/chauffeur/mes-courses*" },
                { "/": "/chauffeur/profil*" },
                { "/": "/chauffeur/connexion*" },
              ],
            },
            {
              appIDs: clientBundleIds().map((id) => `${teamId}.${id}`),
              components: [
                // La vue JSON publique n'est pas une page : elle ne s'ouvre jamais dans l'appli.
                { "/": "/t/*/vue", exclude: true, comment: "Vue JSON : jamais ouverte dans l'appli" },
                { "/": "/t/*", comment: "Suivi d'un trajet partagé (appli Client)" },
              ],
            },
          ]
        : [],
    },
  };

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
  });
}
