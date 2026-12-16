import { clientRoute, readJsonObject } from "@/lib/client/route";
import { rateRide } from "@/lib/client/rating";

export const dynamic = "force-dynamic";

// POST { stars, comment? } : note de la course terminée du compte (une seule fois).
export const POST = clientRoute<{ id: string }>(
  "client/rides/rating",
  async ({ request, client, params }) => rateRide(client.uid, params.id, await readJsonObject(request)),
  { rate: { bucket: "rating", max: 10 } }
);
