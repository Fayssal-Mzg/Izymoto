// Lien reçu avant que la session soit prête (ouverture à froid) : on garde le chemin
// quelques instants, puis l'appli l'ouvre une fois le client connecté et son profil complet. Le chemin
// vient de la liste blanche de `parseDeepLink` ; il ne déclenche aucune action.
let pending: { path: string; at: number } | null = null;

export function setPendingPath(path: string): void {
  // Un lien refusé (accueil) n'efface pas un lien légitime déjà en attente.
  if (path === "/") return;
  pending = { path, at: Date.now() };
}

export function takePendingPath(maxAgeMs = 60_000): string | null {
  const value = pending;
  pending = null;
  return value && Date.now() - value.at <= maxAgeMs ? value.path : null;
}
