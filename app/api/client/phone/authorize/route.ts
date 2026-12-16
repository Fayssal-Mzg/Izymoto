import { NextResponse } from "next/server";
import { AdminAuthError } from "@/lib/firebase/admin-server";
import { PhoneError, authorizeSend, clientIp, parseAuthorizeBody, requirePhoneClient } from "@/lib/phone/verification";

// POST /api/client/phone/authorize { phoneNumber (E.164), deviceId } — autorisation d'envoi d'un SMS de vérification
// (lot M4b2, D-034). Le compte est celui du jeton Firebase (Bearer) ; aucun identifiant de compte n'est lu dans le
// corps. Plafonds par couple compte+numéro, appareil, compte, adresse IP (x-forwarded-for, haché) et plafond global
// journalier (voir lib/phone/verification.ts). 429 + Retry-After.

export async function POST(request: Request) {
  try {
    const { uid } = await requirePhoneClient(request);
    const input = parseAuthorizeBody(await request.json().catch(() => null));
    const result = await authorizeSend(uid, { ...input, ip: clientIp(request) });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof AdminAuthError) {
      return NextResponse.json({ error: err.message, code: err.status === 401 ? "unauthenticated" : "auth_unavailable" }, { status: err.status });
    }
    if (err instanceof PhoneError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status, headers: err.retryAfterSeconds ? { "Retry-After": String(err.retryAfterSeconds) } : undefined }
      );
    }
    console.error("[phone/authorize] erreur:", err);
    return NextResponse.json({ error: "Erreur serveur", code: "server_error" }, { status: 500 });
  }
}
