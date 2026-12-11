import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/firebase/admin-server";
import { finalizeUpload } from "@/lib/drivers/documentsServer";
import { driverErrorResponse } from "@/lib/drivers/errors";

// lot M3a : POST /api/driver/documents/finalize { uploadId, kind, filename }
// -> contrôle du contenu réel, copie vers drivers/{uid}/, mise à jour de la fiche.
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return NextResponse.json(await finalizeUpload(auth.uid, body));
  } catch (err) {
    return driverErrorResponse(err, "driver/documents/finalize");
  }
}
