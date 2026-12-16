import { NextResponse } from "next/server";
import { AdminAuthError, requireAdmin } from "@/lib/firebase/admin-server";
import { getPricingConfig, resetPricingConfigCache, updatePricingConfig, validatePricingPatch } from "@/lib/client/pricingConfig";

export const dynamic = "force-dynamic";

// GET / PUT /api/admin/settings/pricing : configuration serveur de l'appli Client (D-028).
// Admin seulement (jeton vérifié + users/{uid}.isAdmin) ; chaque modification est journalisée.

async function admin(request: Request) {
  try {
    return await requireAdmin(request);
  } catch (err) {
    if (err instanceof AdminAuthError) {
      return NextResponse.json({ error: err.message, code: err.status === 401 ? "unauthenticated" : "forbidden" }, { status: err.status });
    }
    throw err;
  }
}

export async function GET(request: Request) {
  const a = await admin(request);
  if (a instanceof NextResponse) return a;
  resetPricingConfigCache();
  return NextResponse.json({ config: await getPricingConfig() });
}

export async function PUT(request: Request) {
  const a = await admin(request);
  if (a instanceof NextResponse) return a;
  const body: unknown = await request.json().catch(() => null);
  let v: ReturnType<typeof validatePricingPatch>;
  try {
    v = validatePricingPatch(body);
  } catch {
    v = { ok: false, error: "Corps invalide." };
  }
  if (!v.ok) return NextResponse.json({ error: v.error, code: "invalid_settings" }, { status: 400 });
  try {
    return NextResponse.json({ config: await updatePricingConfig(a.uid, v.patch) });
  } catch (err) {
    console.error("[admin/settings/pricing] erreur:", err);
    return NextResponse.json({ error: "Erreur serveur", code: "server_error" }, { status: 500 });
  }
}
