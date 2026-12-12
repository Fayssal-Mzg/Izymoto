import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/firebase/admin-server";
import { createReadUrl } from "@/lib/drivers/documentsServer";
import { DriverApiError, driverErrorResponse } from "@/lib/drivers/errors";

// lot M3a : GET /api/admin/drivers/{uid}/documents/{kind} -> { url } signée en lecture (5 min).
// Admin seulement ; chaque lecture est journalisée (auditLogs « admin.document.read »).
export async function GET(request: Request, { params }: { params: { uid: string; kind: string } }) {
  try {
    const admin = await requireAdmin(request);
    // Firestore réserve les identifiants de la forme __x__.
    if (!/^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/.test(params.uid)) {
      throw new DriverApiError(400, "INVALID_UID", "Identifiant chauffeur invalide.");
    }
    return NextResponse.json(await createReadUrl(params.uid, params.kind, { uid: admin.uid }), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return driverErrorResponse(err, "admin/drivers/documents");
  }
}
