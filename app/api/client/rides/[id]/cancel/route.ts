import { clientRoute, fail, readJsonObject } from "@/lib/client/route";
import { cancelRide, previewCancellation } from "@/lib/client/cancel";

export const dynamic = "force-dynamic";

// GET : aperçu des frais d'annulation (aucune écriture).
export const GET = clientRoute<{ id: string }>(
  "client/rides/cancel-preview",
  async ({ client, params }) => previewCancellation(client.uid, params.id),
  { rate: { bucket: "cancel", max: 10 } }
);

// POST { dryRun?, expectedFeeCents? } : annule la course du compte (idempotent).
export const POST = clientRoute<{ id: string }>(
  "client/rides/cancel",
  async ({ request, client, params }) => {
    const body = await readJsonObject(request, true);
    if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") return fail(400, "invalid_request", "dryRun doit être un booléen.");
    if (body.dryRun === true) return previewCancellation(client.uid, params.id);
    const expected = body.expectedFeeCents;
    if (expected !== undefined && expected !== null && (typeof expected !== "number" || !Number.isFinite(expected))) {
      return fail(400, "invalid_request", "Frais affichés invalides.");
    }
    return cancelRide({ kind: "client", uid: client.uid }, params.id, { expectedFeeCents: typeof expected === "number" ? Math.round(expected) : null });
  },
  { rate: { bucket: "cancel", max: 10 } }
);
