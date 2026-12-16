import { publicShareRetryAfter, publicShareView } from "@/lib/client/share";
import { clientIp } from "@/lib/phone/verification";

// Vue publique d'un trajet partagé, en JSON, pour l'appli Client (lien universel /t/{jeton} ouvert dans l'appli
// par quelqu'un d'autre que le propriétaire : l'appli affiche cette vue au lieu de rouvrir le navigateur).
// Mêmes données et mêmes règles que la page /t/{jeton} : ni nom, ni téléphone du client, ni adresses.
// Jeton inconnu, malformé, révoqué ou course terminée : 404 neutre identique.
export const dynamic = "force-dynamic";

const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer" };

export async function GET(request: Request, { params }: { params: { token: string } }) {
  try {
    // Limite par adresse IP (hachée) : 30 lectures par minute, 429 avec Retry-After.
    const wait = await publicShareRetryAfter(clientIp(request));
    if (wait !== null) return Response.json({ code: "rate_limited" }, { status: 429, headers: { ...HEADERS, "Retry-After": String(wait) } });
    const view = await publicShareView(params.token);
    if (!view) return Response.json({ code: "unavailable" }, { status: 404, headers: HEADERS });
    return Response.json({ view }, { status: 200, headers: HEADERS });
  } catch (err) {
    console.error("[t/vue] lecture impossible:", err);
    return Response.json({ code: "server_error" }, { status: 500, headers: HEADERS });
  }
}
