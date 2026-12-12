// Client des routes API de izymoto.com (lot M1b). Toute requête porte le jeton Firebase de
// l'utilisateur en `Authorization: Bearer` ; aucun identifiant de compte n'est placé dans le
// corps (le serveur déduit le compte du jeton). L'URL du serveur vient de la configuration.

export interface ApiRequest {
  url: string;
  init: { method: "POST" | "GET"; headers: Record<string, string>; body?: string };
}

export class ApiError extends Error {
  constructor(public status: number, public code: string | undefined, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

export function normalizeBaseUrl(raw: string | undefined): string {
  const value = (raw ?? "").trim().replace(/\/+$/, "");
  // http vers la machine de développement : jamais dans une compilation (NODE_ENV = production).
  const devHttpAllowed = process.env.NODE_ENV !== "production";
  const isDevHttp = /^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?$/i.test(value);
  if (!/^https:\/\/[^\s/]+$/i.test(value) && !(devHttpAllowed && isDevHttp)) {
    throw new Error("URL du serveur invalide ou absente (EXPO_PUBLIC_API_BASE_URL).");
  }
  return value;
}

export function buildApiRequest(baseUrl: string, path: string, idToken: string, body?: unknown): ApiRequest {
  if (!/^\/api\/[a-z0-9/_-]+$/i.test(path)) throw new Error("Chemin d'API invalide.");
  if (!idToken) throw new Error("Jeton d'authentification manquant.");
  const headers: Record<string, string> = { Authorization: `Bearer ${idToken}` };
  const init: ApiRequest["init"] = { method: "POST", headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return { url: `${normalizeBaseUrl(baseUrl)}${path}`, init };
}

export type FetchLike = (url: string, init: ApiRequest["init"]) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

// Appelle la route et renvoie aussi le code HTTP (ex. 202 de /api/push/register) ; le message
// d'erreur du serveur est repris tel quel.
export async function apiPostWithStatus<T = Record<string, unknown>>(
  baseUrl: string,
  path: string,
  idToken: string,
  body?: unknown,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<{ status: number; data: T }> {
  const { url, init } = buildApiRequest(baseUrl, path, idToken, body);
  const res = await fetchImpl(url, init);
  const data = ((await res.json().catch(() => ({}))) ?? {}) as { error?: unknown; code?: unknown };
  if (!res.ok) {
    throw new ApiError(
      res.status,
      typeof data.code === "string" ? data.code : undefined,
      typeof data.error === "string" && data.error ? data.error : "La requête n'a pas pu aboutir. Réessayez ou contactez-nous."
    );
  }
  return { status: res.status, data: data as T };
}

// Appelle la route ; le message d'erreur du serveur est repris tel quel.
export async function apiPost<T = Record<string, unknown>>(
  baseUrl: string,
  path: string,
  idToken: string,
  body?: unknown,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<T> {
  return (await apiPostWithStatus<T>(baseUrl, path, idToken, body, fetchImpl)).data;
}
