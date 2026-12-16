// Garde-fou de configuration (M4b2) : le module natif de Firebase (SMS) lit `google-services.json` (projet fixé à la
// compilation, variable EAS GOOGLE_SERVICES_JSON), alors que la session JavaScript lit EXPO_PUBLIC_FIREBASE_*. Si les
// deux projets diffèrent, le SMS partirait d'un projet et le numéro serait rattaché à un autre : l'appli refuse de
// démarrer (écran « Configuration refusée »).
export function nativeFirebaseProblems(nativeProjectId: string | null | undefined, jsProjectId: string | null | undefined): string[] {
  const native = (nativeProjectId ?? "").trim();
  const js = (jsProjectId ?? "").trim();
  if (!native) return ["Module Firebase natif : projet introuvable (google-services.json absent ou invalide)."];
  if (!js) return ["EXPO_PUBLIC_FIREBASE_PROJECT_ID : absent."];
  if (native !== js) return [`Projet Firebase du module natif (google-services.json) différent du projet de l'application : ${native} / ${js}.`];
  return [];
}
