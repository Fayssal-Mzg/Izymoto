// Garde-fou de configuration (lot M3) : une compilation de profil `preview` ou `development`
// ne doit jamais viser la production. Miroir de la garde « production » de app.config.ts.
//
// Fichier JavaScript volontairement : le chargeur de app.config.ts d'Expo ne transpile pas les autres
// fichiers TypeScript importés. Types dans config-guard.d.ts. Fonctions pures, aucun accès à l'environnement.

const PRODUCTION_FIREBASE_PROJECT = "izymoto";
const PRODUCTION_API_URLS = ["https://izymoto.com", "https://www.izymoto.com"];

/** Liste des problèmes (vide si la configuration est acceptable pour le profil). */
function nonProductionConfigProblems({ profile, firebaseProjectId, apiBaseUrl }) {
  if (profile !== "preview" && profile !== "development") return [];
  const problems = [];
  if (String(firebaseProjectId ?? "").trim().toLowerCase() === PRODUCTION_FIREBASE_PROJECT) {
    problems.push(`EXPO_PUBLIC_FIREBASE_PROJECT_ID vise le projet de production (« ${PRODUCTION_FIREBASE_PROJECT} »)`);
  }
  const url = String(apiBaseUrl ?? "").trim().replace(/\/+$/, "").toLowerCase();
  if (PRODUCTION_API_URLS.includes(url)) {
    problems.push("EXPO_PUBLIC_API_BASE_URL vise la production (https://izymoto.com)");
  }
  return problems;
}

/** Lève une erreur si un profil preview / development vise la production. */
function assertNonProductionConfig(input) {
  const problems = nonProductionConfigProblems(input);
  if (problems.length > 0) {
    throw new Error(
      `Compilation « ${input.profile} » refusée : ${problems.join(" ; ")}. Les profils preview et development utilisent le staging (voir mobile/README.md, « Tester sur staging »).`
    );
  }
}

module.exports = { nonProductionConfigProblems, assertNonProductionConfig };
