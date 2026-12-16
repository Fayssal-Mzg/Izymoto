import { NextResponse } from "next/server";
import { AdminAuthError, requireAuth } from "@/lib/firebase/admin-server";
import { cancelRide } from "@/lib/client/cancel";
import { ClientApiError, assertStripeKeyAllowed, errorResponse } from "@/lib/client/route";

export const dynamic = "force-dynamic";

// POST /api/rides/no-show { bookingId } : « client absent », déclaré par le chauffeur assigné après
// la durée d'attente configurée sur place. Course annulée, frais (50 % du prix, 10 € au moins)
// encaissés sur l'empreinte, part chauffeur de 80 %. Le chauffeur est identifié par son jeton.
export async function POST(request: Request) {
  let auth;
  try {
    auth = await requireAuth(request);
  } catch (err) {
    if (err instanceof AdminAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: "Erreur d'authentification" }, { status: 500 });
  }
  try {
    assertStripeKeyAllowed();
    const raw: unknown = await request.json().catch(() => null);
    const bookingId = raw && typeof raw === "object" ? (raw as { bookingId?: unknown }).bookingId : undefined;
    const result = await cancelRide({ kind: "driver_no_show", uid: auth.uid }, bookingId);
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ClientApiError && err.status === 404) {
      return NextResponse.json({ error: "Course introuvable.", code: "NOT_FOUND" }, { status: 404 });
    }
    return errorResponse(err, "rides/no-show");
  }
}
