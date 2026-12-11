import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/firebase/admin-server";
import { setAvailability } from "@/lib/drivers/availability";
import { driverErrorResponse } from "@/lib/drivers/errors";

// lot M3a : POST /api/driver/availability { availability: "online" | "offline" }.
// Le chauffeur est identifié par son jeton, jamais par le corps.
export async function POST(request: Request) {
  try {
    const auth = await requireAuth(request);
    const body = (await request.json().catch(() => ({}))) as { availability?: unknown };
    return NextResponse.json(await setAvailability(auth.uid, body.availability));
  } catch (err) {
    return driverErrorResponse(err, "driver/availability");
  }
}
