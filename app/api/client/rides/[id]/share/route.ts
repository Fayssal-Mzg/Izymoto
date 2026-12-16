import { clientRoute } from "@/lib/client/route";
import { createShare, revokeShare } from "@/lib/client/share";

export const dynamic = "force-dynamic";

// POST : crée le lien de partage de la course du compte (remplace le précédent). DELETE : le révoque.
export const POST = clientRoute<{ id: string }>("client/rides/share", async ({ client, params }) => createShare(client.uid, params.id), {
  rate: { bucket: "share", max: 10 },
});
export const DELETE = clientRoute<{ id: string }>("client/rides/share-revoke", async ({ client, params }) => revokeShare(client.uid, params.id), {
  rate: { bucket: "share", max: 10 },
});
