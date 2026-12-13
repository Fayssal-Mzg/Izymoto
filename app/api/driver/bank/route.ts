import { NextResponse } from "next/server";
import { recentLoginToApiError, requireDriverMaybeRecent, setDriverBank } from "@/lib/drivers/bankServer";
import { driverErrorResponse, readJsonObject } from "@/lib/drivers/errors";

// POST /api/driver/bank { iban, bic?, accountHolder } : lot « IBAN journalisé ».
// Le chauffeur est identifié par son jeton ; aucun uid n'est lu dans le corps.
// La réponse ne contient jamais l'IBAN complet.
export async function POST(request: Request) {
  try {
    const { auth, recent } = await requireDriverMaybeRecent(request);
    const body = await readJsonObject(request);
    const result = await setDriverBank({ uid: auth.uid, role: "driver" }, auth.uid, body, { recent });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return driverErrorResponse(recentLoginToApiError(err), "driver/bank");
  }
}
