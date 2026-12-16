import { clientRoute } from "@/lib/client/route";
import { getPricingConfig, publicConfig } from "@/lib/client/pricingConfig";
import { SHORTCUTS } from "@/lib/client/shortcuts";

export const dynamic = "force-dynamic";

// GET /api/client/config : paramètres serveur affichés par l'appli (contrat docs/api/client-v1.md §2),
// dont la liste canonique des raccourcis aéroports et gares.
export const GET = clientRoute("client/config", async () => ({ ...publicConfig(await getPricingConfig()), shortcuts: SHORTCUTS }), {
  rate: { bucket: "read", max: 120 },
});
