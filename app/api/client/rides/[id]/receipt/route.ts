import { clientRoute } from "@/lib/client/route";
import { rideReceipt } from "@/lib/client/receipt";

export const dynamic = "force-dynamic";

// GET : reçu (pas une facture, D-032) de la course terminée du compte, ou de la course annulée avec frais encaissés.
export const GET = clientRoute<{ id: string }>(
  "client/rides/receipt",
  async ({ client, params }) => rideReceipt(client.uid, params.id),
  { rate: { bucket: "receipt", max: 20 } }
);
