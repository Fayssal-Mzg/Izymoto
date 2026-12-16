import { ClientApiError } from "./errors";

// Client HTTP de l'API Client v1 (docs/api/client-v1.md). Jeton Firebase en Bearer sur chaque appel, base
// EXPO_PUBLIC_API_BASE_URL, délai maximal, erreurs typées. Aucun identifiant de compte dans les requêtes (le
// serveur déduit le compte du jeton). Rien n'est journalisé : ni jeton, ni corps, ni adresse.

// Même règle que packages/shared (normalizeBaseUrl) : https obligatoire ; http seulement vers la machine de
// développement et jamais dans une compilation (NODE_ENV = production). Copie locale pour garder ce module pur.
export function normalizeBaseUrl(raw: string | undefined): string {
  const value = (raw ?? "").trim().replace(/\/+$/, "");
  const devHttpAllowed = process.env.NODE_ENV !== "production";
  const isDevHttp = /^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?$/i.test(value);
  // https strict : hôte et port seulement (ni identifiants, ni requête, ni fragment, ni chemin).
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(value) && !(devHttpAllowed && isDevHttp)) {
    throw new Error("URL du serveur invalide ou absente (EXPO_PUBLIC_API_BASE_URL).");
  }
  return value;
}

export type Method = "GET" | "POST" | "PUT" | "DELETE";

export type FetchImpl = (
  url: string,
  init: { method: Method; headers: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: "error" }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; headers?: { get(name: string): string | null } }>;

export interface ClientApiOptions {
  baseUrl: string | undefined;
  getToken: () => Promise<string>;
  fetchImpl?: FetchImpl;
  timeoutMs?: number;
}

export interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  /** Délai propre à cet appel (ms). */
  timeoutMs?: number;
}

export const DEFAULT_TIMEOUT_MS = 15_000;
/** Plafond de l'attente annoncée au client après un 429. */
export const MAX_RETRY_AFTER_S = 120;
const PATH = /^\/api\/client\/[A-Za-z0-9/_-]+$/;

export function createClientApi(options: ClientApiOptions) {
  const fetchImpl = options.fetchImpl ?? (fetch as unknown as FetchImpl);

  async function request<T = unknown>(method: Method, path: string, opts: RequestOptions = {}): Promise<T> {
    if (!PATH.test(path)) throw new Error("Chemin d'API invalide.");
    const base = normalizeBaseUrl(options.baseUrl);
    let token: string;
    try {
      token = await options.getToken();
    } catch {
      throw new ClientApiError(401, "unauthenticated", "Session expirée.");
    }
    if (!token) throw new ClientApiError(401, "unauthenticated", "Session expirée.");

    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(opts.query ?? {})) if (value !== undefined) params.set(key, String(value));
    const qs = params.toString();
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: "application/json" };
    const init: Parameters<FetchImpl>[1] = { method, headers };
    if (opts.body !== undefined && method !== "GET") {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }

    const controller = new AbortController();
    init.signal = controller.signal;
    // Aucune redirection suivie : le jeton Bearer ne doit jamais partir vers un autre hôte.
    init.redirect = "error";
    const timeoutMs = opts.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ClientApiError(0, "timeout", "Délai dépassé."));
      }, timeoutMs);
    });

    try {
      const res = await Promise.race([fetchImpl(`${base}${path}${qs ? `?${qs}` : ""}`, init), timeout]);
      const data = (await Promise.race([res.json().catch(() => ({})), timeout])) ?? {};
      if (!res.ok) {
        const body = (typeof data === "object" ? data : {}) as Record<string, unknown>;
        const { error, code, ...extra } = body;
        const retry = Number(res.headers?.get("Retry-After"));
        throw new ClientApiError(
          res.status,
          typeof code === "string" ? code : res.status === 401 ? "unauthenticated" : res.status === 429 ? "rate_limited" : res.status >= 500 ? "server_error" : "invalid_request",
          typeof error === "string" ? error : "",
          extra,
          Number.isFinite(retry) && retry > 0 ? Math.min(retry, MAX_RETRY_AFTER_S) : undefined
        );
      }
      return data as T;
    } catch (e) {
      if (e instanceof ClientApiError) throw e;
      throw new ClientApiError(0, "network", "Réseau indisponible.");
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return { request };
}

export type ClientApi = ReturnType<typeof createClientApi>;
