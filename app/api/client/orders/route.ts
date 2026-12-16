import { clientRoute, readJsonObject } from "@/lib/client/route";
import { createOrder } from "@/lib/client/orders";

export const dynamic = "force-dynamic";

// POST /api/client/orders { quoteId, note?, luggage?, expectedTotalCents? } : prix recalculé,
// empreinte Stripe, paramètres PaymentSheet.
export const POST = clientRoute(
  "client/orders",
  async ({ request, client }) => createOrder(client, await readJsonObject(request)),
  { rate: { bucket: "orders", max: 10 } }
);
