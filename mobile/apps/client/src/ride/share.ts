// Partage du trajet (M4e) : lien `/t/{jeton}` fourni par le serveur, lecture de la vue publique, mémoire locale
// des jetons créés par ce compte (pour reconnaître « sa » course quand le lien se rouvre dans l'appli).
// Le jeton n'est jamais journalisé.

import { ClientApiError } from "../api/errors";
import { normalizeBaseUrl } from "../api/client";
import type { KeyValueStore } from "../payment/pendingOrder";
import { isRideId } from "./ride";

export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const SHARES_KEY = "izymoto.client.shares.";
const MAX_SHARES = 10;

export interface ShareLink {
  url: string;
  token: string;
}

/** Réponse de `POST /api/client/rides/{id}/share` : https, chemin exactement `/t/{jeton}`, sans requête ni fragment. */
export function parseShareLink(raw: unknown, hosts: readonly string[] = linkHostsFor(process.env.EXPO_PUBLIC_API_BASE_URL)): ShareLink {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const { url, token } = o;
  if (typeof url !== "string" || typeof token !== "string" || !SHARE_TOKEN_RE.test(token)) throw new ClientApiError(0, "invalid_response", "Réponse inattendue.");
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/t\/[A-Za-z0-9_-]{43}$/.test(url) || !url.endsWith(`/t/${token}`)) {
    throw new ClientApiError(0, "invalid_response", "Réponse inattendue.");
  }
  // Le lien doit pointer vers le serveur configuré (hors développement en http, où aucun hôte https n'est configuré).
  if (hosts.length > 0 && !hosts.includes(new URL(url).host.toLowerCase())) throw new ClientApiError(0, "invalid_response", "Réponse inattendue.");
  return { url, token };
}

export function shareMessage(url: string): string {
  return `Suivez mon trajet Izymoto en direct : ${url}`;
}

export function shareErrorMessage(error: unknown): string {
  if (error instanceof ClientApiError && error.code === "not_shareable") return "Cette course est terminée : le lien de partage n'est plus disponible.";
  return "Le lien de partage n'a pas pu être créé. Réessayez dans un instant.";
}

// -- Mémoire locale : jeton -> course, par compte (10 au plus, le plus récent en dernier).

export function parseShares(raw: string | null): Record<string, string> {
  if (!raw || raw.length > 4000) return {};
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    const out: Record<string, string> = {};
    for (const [token, id] of Object.entries(data)) if (SHARE_TOKEN_RE.test(token) && isRideId(id)) out[token] = id;
    return out;
  } catch {
    return {};
  }
}

export function addShare(shares: Record<string, string>, token: string, rideId: string): Record<string, string> {
  if (!SHARE_TOKEN_RE.test(token) || !isRideId(rideId)) return shares;
  const entries = Object.entries(shares).filter(([t]) => t !== token);
  entries.push([token, rideId]);
  return Object.fromEntries(entries.slice(-MAX_SHARES));
}

export function createShareStore(store: KeyValueStore, uid: string) {
  const key = SHARES_KEY + uid;
  return {
    async rideFor(token: string): Promise<string | null> {
      if (!SHARE_TOKEN_RE.test(token)) return null;
      return parseShares(await store.getItem(key).catch(() => null))[token] ?? null;
    },
    async remember(token: string, rideId: string): Promise<void> {
      const next = addShare(parseShares(await store.getItem(key).catch(() => null)), token, rideId);
      await store.setItem(key, JSON.stringify(next));
    },
    async clear(): Promise<void> {
      await store.removeItem(key);
    },
  };
}

// -- Vue publique (sans connexion : aucun jeton Firebase n'est envoyé).

export interface PublicShare {
  stepLabel: string;
  driverFirstName: string | null;
  moto: string | null;
  plate: string | null;
  etaAt: string | null;
  etaApproximate: boolean;
}

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

export function parsePublicShare(raw: unknown): PublicShare {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const v = root.view && typeof root.view === "object" && !Array.isArray(root.view) ? (root.view as Record<string, unknown>) : null;
  const stepLabel = v ? str(v.stepLabel, 100) : null;
  if (!v || !stepLabel) throw new ClientApiError(0, "invalid_response", "Réponse inattendue.");
  const m = v.moto && typeof v.moto === "object" && !Array.isArray(v.moto) ? (v.moto as Record<string, unknown>) : null;
  const eta = typeof v.etaAt === "string" && Number.isFinite(Date.parse(v.etaAt)) ? v.etaAt : null;
  return {
    stepLabel,
    driverFirstName: str(v.driverFirstName, 60),
    moto: m ? [str(m.brand, 60), str(m.model, 60), str(m.color, 40)].filter(Boolean).join(" ") || null : null,
    plate: m ? str(m.plate, 20) : null,
    etaAt: eta,
    etaApproximate: v.etaApproximate === true,
  };
}

/** `GET {base}/t/{jeton}/vue` : lien mort ou inconnu -> 404 (`unavailable`). Aucun en-tête d'identification. */
export async function fetchPublicShare(baseUrl: string | undefined, token: string, fetchImpl: typeof fetch = fetch, timeoutMs = 15_000): Promise<PublicShare> {
  if (!SHARE_TOKEN_RE.test(token)) throw new ClientApiError(404, "unavailable", "Lien indisponible.");
  const base = normalizeBaseUrl(baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/t/${token}/vue`, { method: "GET", headers: { Accept: "application/json" }, redirect: "error", signal: controller.signal });
    if (res.status === 404) throw new ClientApiError(404, "unavailable", "Lien indisponible.");
    if (!res.ok) throw new ClientApiError(res.status, "server_error", "Service indisponible.");
    return parsePublicShare(await res.json().catch(() => ({})));
  } catch (e) {
    if (e instanceof ClientApiError) throw e;
    throw new ClientApiError(0, "network", "Réseau indisponible.");
  } finally {
    clearTimeout(timer);
  }
}

/** Hôte du serveur configuré (base https seule) : les seuls liens `https` acceptés pointent vers lui. */
export function linkHostsFor(baseUrl: string | undefined): string[] {
  try {
    const base = normalizeBaseUrl(baseUrl);
    return base.startsWith("https://") ? [new URL(base).host.toLowerCase()] : [];
  } catch {
    return [];
  }
}
