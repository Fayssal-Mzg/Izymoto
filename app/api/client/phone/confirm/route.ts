import { NextResponse } from "next/server";
import { AdminAuthError } from "@/lib/firebase/admin-server";
import { PhoneError, confirmVerifiedPhone, requirePhoneClient } from "@/lib/phone/verification";

// POST /api/client/phone/confirm (corps ignoré) — enregistre dans users/{uid} le numéro VÉRIFIÉ lu dans le jeton
// Firebase (`phone_number`, rafraîchi par l'appli après le rattachement du numéro). Le numéro n'est jamais pris du
// corps : l'appli ne peut pas déclarer un numéro vérifié.

export async function POST(request: Request) {
  try {
    const ctx = await requirePhoneClient(request);
    const { phoneNumber } = await confirmVerifiedPhone(ctx);
    return NextResponse.json({ verified: true, phoneNumber });
  } catch (err) {
    if (err instanceof AdminAuthError) {
      return NextResponse.json({ error: err.message, code: err.status === 401 ? "unauthenticated" : "auth_unavailable" }, { status: err.status });
    }
    if (err instanceof PhoneError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    console.error("[phone/confirm] erreur:", err);
    return NextResponse.json({ error: "Erreur serveur", code: "server_error" }, { status: 500 });
  }
}
