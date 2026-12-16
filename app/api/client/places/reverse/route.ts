import { clientRoute } from "@/lib/client/route";
import { reverseGeocode } from "@/lib/client/reverse";

export const dynamic = "force-dynamic";

// GET /api/client/places/reverse?lat=&lng= : adresse au format du devis pour une position.
export const GET = clientRoute(
  "client/places/reverse",
  async ({ request }) => {
    const q = new URL(request.url).searchParams;
    return { place: await reverseGeocode(q.get("lat"), q.get("lng")) };
  },
  { rate: { bucket: "details", max: 30, store: "memory" } }
);
