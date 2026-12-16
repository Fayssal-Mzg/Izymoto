import { clientRoute, readJsonObject } from "@/lib/client/route";
import { deletePlace, updatePlace } from "@/lib/client/savedPlaces";

export const dynamic = "force-dynamic";

export const PUT = clientRoute<{ id: string }>(
  "client/saved-places/update",
  async ({ request, client, params }) => updatePlace(client.uid, params.id, await readJsonObject(request)),
  { rate: { bucket: "places-write", max: 30 } }
);

export const DELETE = clientRoute<{ id: string }>("client/saved-places/delete", async ({ client, params }) => deletePlace(client.uid, params.id), {
  rate: { bucket: "places-write", max: 30 },
});
