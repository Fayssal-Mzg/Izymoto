// Révocation du jeton Apple à la suppression du compte (D-018, règle Apple 5.1.1(v)).
//
// Le SDK Firebase JS ne sait révoquer qu'un jeton d'ACCÈS Apple (`revokeAccessToken`, type
// ACCESS_TOKEN en dur) ; la connexion native Apple ne fournit qu'un code d'autorisation.
// Comme le SDK natif iOS (`revokeToken(withAuthorizationCode:)`), on appelle directement
// l'API REST Identity Toolkit avec le type de jeton CODE : Google échange le code contre un
// jeton Apple puis le révoque.
//
// Hôte FIXE (jamais dérivé d'un lien ni d'une réponse), HTTPS, aucun passage par izymoto.com.
// Ne journalise jamais le code ni le jeton. Ne lève jamais d'exception : "ok" ou "failed".

export const REVOKE_TOKEN_ENDPOINT = "https://identitytoolkit.googleapis.com/v2/accounts:revokeToken";

export type AppleRevocationResult = "ok" | "failed";

export type RevocationFetch = (
  url: string,
  init: { method: "POST"; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number }>;

export interface RevocationDeps {
  apiKey: string | undefined;
  // Identifiant de l'appli iOS : le code natif est émis pour lui (et non pour le Services ID
  // web) ; le SDK natif l'envoie dans cet en-tête, que Google utilise aussi pour les clés
  // d'API restreintes aux applis iOS.
  iosBundleId?: string;
  fetchImpl?: RevocationFetch;
  timeoutMs?: number;
}

export function buildRevocationRequest(apiKey: string, authorizationCode: string, idToken: string, iosBundleId?: string) {
  return {
    url: `${REVOKE_TOKEN_ENDPOINT}?key=${encodeURIComponent(apiKey)}`,
    headers: {
      "Content-Type": "application/json",
      ...(iosBundleId ? { "X-Ios-Bundle-Identifier": iosBundleId } : {}),
    } as Record<string, string>,
    body: JSON.stringify({ providerId: "apple.com", tokenType: "CODE", token: authorizationCode, idToken }),
  };
}

export async function revokeAppleCode(
  authorizationCode: string | null | undefined,
  idToken: string | null | undefined,
  deps: RevocationDeps
): Promise<AppleRevocationResult> {
  if (!deps.apiKey || !authorizationCode || !idToken) return "failed";
  const controller = typeof AbortController === "undefined" ? undefined : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), deps.timeoutMs ?? 15000) : undefined;
  try {
    const { url, headers, body } = buildRevocationRequest(deps.apiKey, authorizationCode, idToken, deps.iosBundleId);
    const doFetch = deps.fetchImpl ?? (fetch as unknown as RevocationFetch);
    const res = await doFetch(url, { method: "POST", headers, body, ...(controller ? { signal: controller.signal } : {}) });
    return res.ok && res.status >= 200 && res.status < 300 ? "ok" : "failed";
  } catch {
    // Réseau, délai dépassé, réponse illisible : jamais de détail journalisé (code et jeton sensibles).
    return "failed";
  } finally {
    if (timer) clearTimeout(timer);
  }
}
