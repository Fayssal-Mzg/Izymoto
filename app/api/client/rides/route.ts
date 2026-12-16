import { clientRoute } from "@/lib/client/route";
import { listRides } from "@/lib/client/rides";

export const dynamic = "force-dynamic";

// GET /api/client/rides?scope=upcoming|past&limit=&cursor= : courses du compte.
export const GET = clientRoute(
  "client/rides",
  async ({ request, client }) => {
    const q = new URL(request.url).searchParams;
    return listRides(client.uid, q.get("scope"), q.get("limit"), q.get("cursor"));
  },
  { rate: { bucket: "read", max: 120 } }
);
