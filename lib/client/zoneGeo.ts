import { haversineKm, type LatLng, type ZoneKey } from "@/lib/pricing";

// Cohérence adresse / coordonnées. Le prix d'un forfait dépend de la zone lue dans le TEXTE de
// l'adresse (code postal + mot-clé) : sans contrôle, un client pourrait envoyer « Orly 94390 »
// avec des coordonnées à l'autre bout de l'Île-de-France. Chaque zone a un centre et un rayon
// larges ; hors rayon -> `address_mismatch`.

const PARIS: LatLng = { lat: 48.8566, lng: 2.3522 };

const ZONES: Record<ZoneKey, { center: LatLng; radiusKm: number }> = {
  paris: { center: PARIS, radiusKm: 12 },
  petite_couronne: { center: PARIS, radiusKm: 30 },
  grande_couronne: { center: PARIS, radiusKm: 110 },
  roissy: { center: { lat: 49.0097, lng: 2.5479 }, radiusKm: 8 },
  orly: { center: { lat: 48.7262, lng: 2.3652 }, radiusKm: 7 },
  leBourget: { center: { lat: 48.9694, lng: 2.4414 }, radiusKm: 6 },
  beauvais: { center: { lat: 49.4544, lng: 2.1128 }, radiusKm: 8 },
  disneyland: { center: { lat: 48.8722, lng: 2.7758 }, radiusKm: 12 },
  laDefense: { center: { lat: 48.892, lng: 2.236 }, radiusKm: 5 },
  hors_forfait: { center: PARIS, radiusKm: 300 },
};

export function coordsMatchZone(zone: ZoneKey, point: LatLng): boolean {
  const z = ZONES[zone];
  return haversineKm(z.center, point) <= z.radiusKm;
}
