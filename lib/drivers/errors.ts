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
  console.error(`[${tag}] erreur:`, err);
  return NextResponse.json({ error: "Erreur serveur" }, { status: 500 });
}
