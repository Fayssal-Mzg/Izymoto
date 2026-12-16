import { clientRoute, readJsonObject } from "@/lib/client/route";
import { placeDetails } from "@/lib/client/places";

export const dynamic = "force-dynamic";

// POST /api/client/places/details { placeId, sessionToken } : adresse normalisée et coordonnées.
export const POST = clientRoute(
  "client/places/details",
  async ({ request }) => {
    const body = await readJsonObject(request);
    return { place: await placeDetails(body.placeId, body.sessionToken) };
  },
  { rate: { bucket: "details", max: 30, store: "memory" } }
);
