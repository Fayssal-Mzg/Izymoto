import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/api/cronAuth";
import { sweepExpiredRides } from "@/lib/client/expire";

// D-038 : annulation automatique faute de chauffeur (course de l'appli Client sans chauffeur 10 min après la commande,
// ou à l'heure prévue pour une réservation). Même protection que les autres tâches : « Authorization: Bearer <CRON_SECRET> ».
// Les lectures de course et les tentatives d'acceptation déclenchent aussi l'annulation ; cette tâche couvre le reste.

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!cronAuthorized(request)) return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  try {
    const result = await sweepExpiredRides();
    console.log("[cron expire-rides]", result);
    return NextResponse.json(result);
  } catch (err) {
    console.error("[cron expire-rides] échec:", err);
    return NextResponse.json({ error: "Échec" }, { status: 500 });
  }
}
