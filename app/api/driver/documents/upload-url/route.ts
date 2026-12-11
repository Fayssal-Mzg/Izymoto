import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/firebase/admin-server";
import { createUploadUrl } from "@/lib/drivers/documentsServer";
import { driverErrorResponse } from "@/lib/drivers/errors";

// lot M3a : POST /api/driver/documents/upload-url { kind, contentType, size }
// -> URL signée (PUT, 5 min) vers un dossier temporaire ; l'appelant vient de son jeton.
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return NextResponse.json(await createUploadUrl(auth.uid, body), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return driverErrorResponse(err, "driver/documents/upload-url");
  }
}
