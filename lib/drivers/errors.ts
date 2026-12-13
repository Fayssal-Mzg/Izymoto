import { NextResponse } from "next/server";
import { AdminAuthError } from "@/lib/firebase/admin-server";

export class DriverApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "DriverApiError";
  }
}

// Réponse d'erreur commune aux routes /api/driver/* et /api/admin/drivers/*.
export function driverErrorResponse(err: unknown, tag: string): NextResponse {
  if (err instanceof AdminAuthError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  if (err instanceof DriverApiError) {
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
  }
  // Routes bancaires : ni objet d'erreur brut ni message dans les journaux (pourraient citer des données saisies).
  if (tag.includes("bank")) {
    console.error(`[${tag}] erreur:`, err instanceof Error ? err.name : typeof err, (err as { code?: unknown })?.code ?? "");
  } else {
    console.error(`[${tag}] erreur:`, err);
  }
  return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
}

// Corps JSON réduit à un objet : absent, illisible, `null`, tableau ou scalaire valent `{}` (donc un 400 métier).
export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  return body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}
