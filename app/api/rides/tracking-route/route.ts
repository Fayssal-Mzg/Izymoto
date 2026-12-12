import { NextResponse } from "next/server";
import { requireAuth, AdminAuthError } from "@/lib/firebase/admin-server";
import { getOrComputeTrackingRoute, TrackingRouteError } from "@/lib/rides/trackingRoute";

// lot M3b : POST /api/rides/tracking-route { bookingId, reroute? }.
// L'appelant (client de la course, ou admin) est identifié par son jeton ; la clé
// Google Routes (GOOGLE_ROUTES_API_KEY) n'est lue que côté serveur. Sans clé : 503
// ROUTES_NOT_CONFIGURED et la page de suivi affiche une estimation à vol d'oiseau.

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let auth;
  try {
    auth = await requireAuth(request);
  } catch (err) {
    if (err instanceof AdminAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Erreur d'authentification" }, { status: 500 });
  }
  try {
    const raw: unknown = await request.json().catch(() => null);
    const body = (raw !== null && typeof raw === "object" ? raw : {}) as { bookingId?: unknown; reroute?: unknown };
    const { route, cached } = await getOrComputeTrackingRoute(auth.uid, body.bookingId, body.reroute === true);
    return NextResponse.json({ route, cached });
  } catch (err) {
    if (err instanceof TrackingRouteError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    console.error("[rides/tracking-route] erreur:", err);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
