import { NextResponse } from "next/server";
import { AdminAuthError, requireAuth } from "@/lib/firebase/admin-server";
import { PushRegistrationError, isExpoPushToken, verifyChallenge } from "@/lib/push/tokens";

// lot 2.5 (D-022) : POST /api/push/verify { token, challenge } — preuve de possession d'un jeton
// détenu par un autre compte. Le défi a été reçu par le téléphone ; il est à usage unique et
// valable 10 minutes. Le compte est celui du jeton Firebase ; tout échec est une réponse générique.

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export async function POST(request: Request) {
  let auth;
  try {
    auth = await requireAuth(request);
  } catch (err) {
    if (err instanceof AdminAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: "Erreur d'authentification" }, { status: 500 });
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const token = body?.token;
  const challenge = body?.challenge;
  if (!isExpoPushToken(token) || typeof challenge !== "string" || !CHALLENGE_RE.test(challenge)) {
    return NextResponse.json({ error: "Vérification invalide.", code: "INVALID_VERIFICATION" }, { status: 400 });
  }
  try {
    if (await verifyChallenge(auth.uid, token, challenge)) return NextResponse.json({ registered: true });
    return NextResponse.json({ error: "Vérification impossible.", code: "VERIFICATION_FAILED" }, { status: 403 });
  } catch (err) {
    if (err instanceof PushRegistrationError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    console.error("[push/verify] erreur:", err);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
