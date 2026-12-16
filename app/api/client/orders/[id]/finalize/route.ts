import { clientRoute } from "@/lib/client/route";
import { finalizeOrder } from "@/lib/client/orders";

export const dynamic = "force-dynamic";

// POST /api/client/orders/{id}/finalize : crée la réservation une fois le paiement autorisé.
export const POST = clientRoute<{ id: string }>(
  "client/orders/finalize",
  async ({ client, params }) => finalizeOrder(client, params.id),
  { rate: { bucket: "finalize", max: 20 } }
);
