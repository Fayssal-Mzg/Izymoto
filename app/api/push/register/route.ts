import { NextResponse } from "next/server";
import { AdminAuthError, requireAuth } from "@/lib/firebase/admin-server";
import { sendPushVerification } from "@/lib/push/send";
import { PushRegistrationError, createChallenge, parseRegistration, registerDevice, tokenHash } from "@/lib/push/tokens";

// lot 2.3 : POST /api/push/register { token, platform, app } — appareil de notification
// du compte appelant. Le compte est celui du jeton Firebase ; tout autre champ est ignoré.
// Jeton libre ou déjà au compte : 200. Jeton détenu par un autre compte (lot 2.5, D-022) : rien
// ne change, un défi est envoyé au jeton et la réponse est 202 ; la réattribution passe par
// /api/push/verify. Plafonds de défis dépassés : 429, sans envoi.

export async function POST(request: Request) {
  let auth;
  try {
    auth = await requireAuth(request);
  } catch (err) {
    if (err instanceof AdminAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: "Erreur d'authentification" }, { status: 500 });
  }
  const reg = parseRegistration(await request.json().catch(() => null));
  if (!reg) {
    return NextResponse.json({ error: "Appareil invalide.", code: "INVALID_DEVICE" }, { status: 400 });
  }
  try {
    if ((await registerDevice(auth.uid, reg)) === "registered") return NextResponse.json({ registered: true });
    const challenge = await createChallenge(auth.uid, reg);
    if (challenge.status === "limited") {
      console.warn(`[push/register] plafond de défis atteint uid=${auth.uid} tokenHash=${tokenHash(reg.token)}`);
      return NextResponse.json({ error: "Trop de vérifications, réessayez plus tard.", code: "TOO_MANY_CHALLENGES" }, { status: 429 });
    }
    if (challenge.status === "created") await sendPushVerification(reg.token, challenge.challenge);
    return NextResponse.json({ registered: false, verification: "sent" }, { status: 202 });
  } catch (err) {
    if (err instanceof PushRegistrationError) return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    console.error("[push/register] erreur:", err);
    return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
  }
}
