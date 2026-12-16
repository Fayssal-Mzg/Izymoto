import { aeroports, gares } from "@/lib/pricing";

// Liste canonique des raccourcis (aéroports et gares des forfaits) : mêmes adresses que
// `lib/pricing` (zones reconnues), coordonnées vérifiées contre `coordsMatchZone` par les tests.
// Exposée par GET /api/client/config : l'appli n'a pas de constantes à elle.

export interface Shortcut {
  id: string;
  kind: "airport" | "station";
  name: string;
  address: string;
  lat: number;
  lng: number;
}

const COORDS: Record<string, { id: string; lat: number; lng: number }> = {
  "Charles de Gaulle (CDG)": { id: "cdg", lat: 49.0097, lng: 2.5479 },
  "Orly (ORY)": { id: "orly", lat: 48.7262, lng: 2.3652 },
  "Beauvais (BVA)": { id: "beauvais", lat: 49.4544, lng: 2.1128 },
  "Le Bourget": { id: "le-bourget", lat: 48.9694, lng: 2.4414 },
  "Gare du Nord": { id: "gare-du-nord", lat: 48.8809, lng: 2.3553 },
  "Gare de Lyon": { id: "gare-de-lyon", lat: 48.8443, lng: 2.3744 },
  "Gare Montparnasse": { id: "gare-montparnasse", lat: 48.8412, lng: 2.319 },
  "Gare de l'Est": { id: "gare-de-l-est", lat: 48.8768, lng: 2.3592 },
  "Gare Saint-Lazare": { id: "gare-saint-lazare", lat: 48.8761, lng: 2.3256 },
  "Gare d'Austerlitz": { id: "gare-d-austerlitz", lat: 48.8421, lng: 2.3651 },
};

export const SHORTCUTS: Shortcut[] = [
  ...aeroports.map((p) => ({ kind: "airport" as const, p })),
  ...gares.map((p) => ({ kind: "station" as const, p })),
].map(({ kind, p }) => ({ id: COORDS[p.nom].id, kind, name: p.nom, address: p.adresse, lat: COORDS[p.nom].lat, lng: COORDS[p.nom].lng }));
