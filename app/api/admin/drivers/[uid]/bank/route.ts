import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/firebase/admin-server";
import {
  assertUid,
  readBankAsAdmin,
  recentLoginToApiError,
  requireRecentAdmin,
  setDriverBank,
} from "@/lib/drivers/bankServer";
import { driverErrorResponse, readJsonObject } from "@/lib/drivers/errors";

// GET /api/admin/drivers/{uid}/bank -> IBAN en clair, admin seulement ; chaque lecture est journalisée
// (auditLogs « admin.bank.read »), dans la même transaction que la lecture.
export async function GET(request: Request, { params }: { params: { uid: string } }) {
  try {
    const admin = await requireAdmin(request);
    const uid = assertUid(params.uid);
    return NextResponse.json(await readBankAsAdmin(admin.uid, uid), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return driverErrorResponse(err, "admin/drivers/bank");
  }
}

// POST /api/admin/drivers/{uid}/bank { iban, bic?, accountHolder, reason } : modification par l'admin.
// Connexion récente et motif obligatoires ; journal et e-mail au chauffeur comme pour une modification par lui.
export async function POST(request: Request, { params }: { params: { uid: string } }) {
  try {
    const admin = await requireRecentAdmin(request);
    const uid = assertUid(params.uid);
    const body = await readJsonObject(request);
    const result = await setDriverBank({ uid: admin.uid, role: "admin" }, uid, body, { recent: true, reason: body.reason });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return driverErrorResponse(recentLoginToApiError(err), "admin/drivers/bank");
  }
}
