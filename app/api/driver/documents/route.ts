import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/firebase/admin-server";
import { deleteDocument } from "@/lib/drivers/documentsServer";
import { driverErrorResponse } from "@/lib/drivers/errors";

// lot M3a : DELETE /api/driver/documents { kind } — fiche en attente seulement.
export async function DELETE(request: Request) {
  try {
    const auth = await requireAuth(request);
    const body = (await request.json().catch(() => ({}))) as { kind?: unknown };
    return NextResponse.json(await deleteDocument(auth.uid, body.kind));
  } catch (err) {
    return driverErrorResponse(err, "driver/documents");
  }
}
