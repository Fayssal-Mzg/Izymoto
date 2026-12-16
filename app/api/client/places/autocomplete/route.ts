import { clientRoute, readJsonObject } from "@/lib/client/route";
import { autocomplete } from "@/lib/client/places";

export const dynamic = "force-dynamic";

// POST /api/client/places/autocomplete { input, sessionToken, near? } : la clé Google reste côté serveur.
export const POST = clientRoute(
  "client/places/autocomplete",
  async ({ request, client }) => {
    const body = await readJsonObject(request);
    return { suggestions: await autocomplete(client.uid, body.input, body.sessionToken, body.near) };
  },
  { rate: { bucket: "autocomplete", max: 60 } }
);
