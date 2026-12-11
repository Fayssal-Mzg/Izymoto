import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/firebase/admin-server";
import { createReadUrl } from "@/lib/drivers/documentsServer";
import { driverErrorResponse } from "@/lib/drivers/errors";

// lot M3a : GET /api/driver/documents/{kind} -> { url } signée en lecture (5 min).
// Le chauffeur ne lit que ses propres documents (uid du jeton).
export async function GET(request: Request, { params }: { params: { kind: string } }) {
  try {
    const auth = await requireAuth(request);
    return NextResponse.json(await createReadUrl(auth.uid, params.kind), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return driverErrorResponse(err, "driver/documents/read");
  }
}
