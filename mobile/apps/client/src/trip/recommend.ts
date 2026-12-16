import type { TripPoint } from "../api/types";
import type { RideView } from "../ride/ride";
import { canRecommend } from "../ride/history";

// « Recommander » (M4f) : relance un devis avec le même départ et la même arrivée qu'une course passée. Le devis ne
// reçoit jamais d'adresse ni de coordonnées : seulement la référence { rideId, point }, que le serveur relit (course
// PASSÉE du même compte, mêmes contrôles de zone). Les adresses affichées ici sont celles déjà fournies par le serveur.

export function recommendPoints(ride: Pick<RideView, "id" | "status" | "depart" | "arrivee" | "departCoords" | "arriveeCoords">): { depart: TripPoint; arrivee: TripPoint } | null {
  if (!canRecommend(ride.status) || !ride.depart || !ride.arrivee || !ride.departCoords || !ride.arriveeCoords) return null;
  return {
    depart: { address: ride.depart, lat: ride.departCoords.lat, lng: ride.departCoords.lng, ref: { rideId: ride.id, point: "depart" } },
    arrivee: { address: ride.arrivee, lat: ride.arriveeCoords.lat, lng: ride.arriveeCoords.lng, ref: { rideId: ride.id, point: "arrivee" } },
  };
}
