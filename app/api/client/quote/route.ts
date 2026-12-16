import { clientRoute, readJsonObject } from "@/lib/client/route";
import { getPricingConfig } from "@/lib/client/pricingConfig";
import { createQuote, parseQuoteRequest } from "@/lib/client/quote";

export const dynamic = "force-dynamic";

// POST /api/client/quote : prix ferme calculé par le serveur (jamais un montant venu de l'appli).
export const POST = clientRoute(
  "client/quote",
  async ({ request, client }) => {
    const req = parseQuoteRequest(await readJsonObject(request));
    return createQuote(client.uid, req, await getPricingConfig());
  },
  { rate: { bucket: "quote", max: 20 } }
);
