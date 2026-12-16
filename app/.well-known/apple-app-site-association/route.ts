// Liens universels iOS (lot M1a). Servi en 200 application/json, sans redirection.
// APPLE_TEAM_ID (non secret) : tant qu'il est absent ou invalide, le fichier est valide mais vide.
export const dynamic = "force-dynamic";

const BUNDLE_ID = "com.izymoto.chauffeur";
// Appli Client (lot M4e, D-033) : liens de partage /t/{jeton} uniquement (même APPLE_TEAM_ID).
const CLIENT_BUNDLE_IDS = ["com.izymoto.client.staging", "com.izymoto.client"];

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
              appIDs: CLIENT_BUNDLE_IDS.map((id) => `${teamId}.${id}`),
              components: [{ "/": "/t/*", comment: "Suivi d'un trajet partagé (appli Client)" }],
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
