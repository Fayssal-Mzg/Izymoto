import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/firebase/admin-server";
import { assertUid, bankHistory } from "@/lib/drivers/bankServer";
import { driverErrorResponse } from "@/lib/drivers/errors";

// GET /api/admin/drivers/{uid}/bank/history -> historique bancaire du chauffeur, valeurs masquées seulement.
export async function GET(request: Request, { params }: { params: { uid: string } }) {
  try {
    await requireAdmin(request);
    return NextResponse.json(await bankHistory(assertUid(params.uid)), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return driverErrorResponse(err, "admin/drivers/bank/history");
  }
}
