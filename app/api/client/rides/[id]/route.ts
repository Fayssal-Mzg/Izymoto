import { clientRoute } from "@/lib/client/route";
import { rideDetail } from "@/lib/client/rides";

export const dynamic = "force-dynamic";

// GET /api/client/rides/{id} : une course du compte (fiche chauffeur publique, position, heure d'arrivée).
export const GET = clientRoute<{ id: string }>(
  "client/rides/detail",
  async ({ client, params }) => rideDetail(client.uid, params.id),
  { rate: { bucket: "read", max: 120 } }
);
