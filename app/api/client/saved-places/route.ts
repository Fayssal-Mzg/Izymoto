import { clientRoute, readJsonObject } from "@/lib/client/route";
import { createPlace, listPlaces } from "@/lib/client/savedPlaces";

export const dynamic = "force-dynamic";

export const GET = clientRoute("client/saved-places", async ({ client }) => listPlaces(client.uid), { rate: { bucket: "read", max: 120 } });

export const POST = clientRoute("client/saved-places/create", async ({ request, client }) => createPlace(client.uid, await readJsonObject(request)), {
  rate: { bucket: "places-write", max: 30 },
});
