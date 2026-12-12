// Garde-fou de configuration (lot M3) : une compilation de profil `preview` ou `development`
// ne doit jamais viser la production. Miroir de la garde « production » de app.config.ts.
//
// Fichier JavaScript volontairement : le chargeur de app.config.ts d'Expo ne transpile pas les autres
// fichiers TypeScript importés. Types dans config-guard.d.ts. Fonctions pures, aucun accès à l'environnement.

const PRODUCTION_FIREBASE_PROJECT = "izymoto";
const PRODUCTION_DOMAIN = "izymoto.com";
const GUARDED_PROFILES = ["preview", "development"];

const normalize = (value) => String(value ?? "").trim().toLowerCase();

/** Vrai si l'URL vise izymoto.com ou un de ses sous-domaines (schéma, port, chemin, requête, point final ignorés). */
function targetsProductionHost(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return false;
  let hostname;
  try {
    hostname = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`).hostname;
  } catch {
    return false;
  }
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  return host === PRODUCTION_DOMAIN || host.endsWith(`.${PRODUCTION_DOMAIN}`);
}

/**
 * Liste des problèmes (vide si la configuration est acceptable). Le profil de compilation ET le canal
 * de mises à jour (figé dans la compilation native) sont tous deux contrôlés, en minuscules.
 */
function nonProductionConfigProblems({ profile, channel, firebaseProjectId, apiBaseUrl }) {
  if (![profile, channel].some((p) => GUARDED_PROFILES.includes(normalize(p)))) return [];
  const problems = [];
  if (normalize(firebaseProjectId) === PRODUCTION_FIREBASE_PROJECT) {
    problems.push(`EXPO_PUBLIC_FIREBASE_PROJECT_ID vise le projet de production (« ${PRODUCTION_FIREBASE_PROJECT} »)`);
  }
  if (targetsProductionHost(apiBaseUrl)) {
    problems.push(`EXPO_PUBLIC_API_BASE_URL vise la production (${PRODUCTION_DOMAIN})`);
  }
  return problems;
}

/** Lève une erreur si un profil preview / development vise la production. */
function assertNonProductionConfig(input) {
  const problems = nonProductionConfigProblems(input);
  if (problems.length > 0) {
    throw new Error(
      `Compilation « ${input.profile ?? input.channel} » refusée : ${problems.join(" ; ")}. Les profils preview et development utilisent le staging (voir mobile/README.md, « Tester sur staging »).`
    );
  }
}

module.exports = { nonProductionConfigProblems, assertNonProductionConfig };
