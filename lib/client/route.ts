import { NextResponse } from "next/server";
import type { DocumentData } from "firebase-admin/firestore";
import { AdminAuthError, getAdminFirestore, requireAuth } from "@/lib/firebase/admin-server";
import { consumeRate, consumeRateMemory } from "@/lib/client/rateLimit";

// Socle des routes /api/client/* (lot M4a, contrat docs/api/client-v1.md).
// - le compte est celui du jeton vérifié, jamais un identifiant du corps ou des en-têtes ;
// - comptes exclus (D-003, D-030) : administrateur, ou fiche chauffeur dont le statut n'est ni
//   « rejected » ni « deleted » (active, en attente, suspendue) -> 403 not_client ;
// - erreurs : { error, code } ; limite de débit par compte.

export class ClientApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
    public headers: Record<string, string> = {}
  ) {
    super(message);
    this.name = "ClientApiError";
  }
}

// Clé Stripe de production interdite hors production (D-034) : une préproduction ne doit jamais
// débiter de vraies cartes. Vérifié par toutes les routes /api/client/*, la route « client absent »
// et le webhook pour les intentions de l'appli.
export const liveStripeKeyOutsideProduction = (): boolean =>
  (process.env.STRIPE_SECRET_KEY ?? "").startsWith("sk_live_") && process.env.VERCEL_ENV !== "production";

export function assertStripeKeyAllowed(): void {
  if (liveStripeKeyOutsideProduction()) {
    console.error("[client] clé Stripe de production refusée hors production (VERCEL_ENV !== production).");
    fail(503, "payment_unavailable", "Le service est momentanément indisponible.");
  }
}

export const fail = (status: number, code: string, message: string, extra: Record<string, unknown> = {}): never => {
  throw new ClientApiError(status, code, message, extra);
};

export interface ClientContext {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  /** Profil `users/{uid}` (undefined s'il n'existe pas encore). */
  user: DocumentData | undefined;
}

const DRIVER_STATUSES_ALLOWED = new Set(["rejected", "deleted"]);

// Authentifie la requête et vérifie que le compte peut utiliser l'appli Client.
export async function authenticateClient(request: Request): Promise<ClientContext> {
  let auth;
  try {
    auth = await requireAuth(request);
  } catch (err) {
    if (err instanceof AdminAuthError) {
      if (err.status === 503) return fail(503, "auth_unavailable", err.message);
      return fail(err.status === 403 ? 403 : 401, "unauthenticated", err.message);
    }
    throw err;
  }
  const db = getAdminFirestore();
  const [userSnap, driverSnap] = await Promise.all([
    db.collection("users").doc(auth.uid).get(),
    db.collection("drivers").doc(auth.uid).get(),
  ]);
  const user = userSnap.data();
  if (user?.isAdmin) return fail(403, "not_client", "Ce compte ne peut pas utiliser l'application Client.");
  if (driverSnap.exists && !DRIVER_STATUSES_ALLOWED.has(String(driverSnap.data()?.status ?? ""))) {
    return fail(403, "not_client", "Ce compte ne peut pas utiliser l'application Client.");
  }
  return { uid: auth.uid, email: auth.email, emailVerified: auth.emailVerified, user };
}

export interface RouteOptions {
  /** Limite par compte et par minute. `memory` : compteur local à l'instance (saisie d'adresse). */
  rate?: { bucket: string; max: number; store?: "firestore" | "memory" };
}

type Handler<P> = (args: { request: Request; client: ClientContext; params: P }) => Promise<unknown>;

export function errorResponse(err: unknown, label: string): NextResponse {
  if (err instanceof ClientApiError) {
    return NextResponse.json({ error: err.message, code: err.code, ...err.extra }, { status: err.status, headers: err.headers });
  }
  console.error(`[${label}] erreur:`, err);
  return NextResponse.json({ error: "Erreur serveur", code: "server_error" }, { status: 500 });
}

export function clientRoute<P = Record<string, string>>(label: string, handler: Handler<P>, options: RouteOptions = {}) {
  return async (request: Request, context?: { params: P }): Promise<NextResponse> => {
    try {
      assertStripeKeyAllowed();
      const client = await authenticateClient(request);
      if (options.rate) {
        const { bucket, max, store } = options.rate;
        const wait = store === "memory" ? consumeRateMemory(client.uid, bucket, max) : await consumeRate(client.uid, bucket, max);
        if (wait !== null) {
          throw new ClientApiError(429, "rate_limited", "Trop de requêtes. Réessayez dans un instant.", {}, { "Retry-After": String(wait) });
        }
      }
      const out = await handler({ request, client, params: (context?.params ?? {}) as P });
      return out instanceof NextResponse ? out : NextResponse.json(out);
    } catch (err) {
      return errorResponse(err, label);
    }
  };
}

// Corps JSON objet (sinon 400).
export async function readJsonObject(request: Request, allowEmpty = false): Promise<Record<string, unknown>> {
  const raw: unknown = await request.json().catch(() => (allowEmpty ? {} : null));
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return fail(400, "invalid_request", "Requête invalide.");
  }
  return raw as Record<string, unknown>;
}
