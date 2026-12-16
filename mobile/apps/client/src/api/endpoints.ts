import type { ClientApi } from "./client";
import {
  parseConfigSavedMax,
  parseOrderStarted,
  parsePlaceDetails,
  parseReversePlace,
  parseQuote,
  parseSavedPlace,
  parseSavedPlaces,
  parseSuggestions,
  type OrderStarted,
  type Quote,
  type QuoteWhen,
  type SavedPlace,
  type SavedPlaceKind,
  type Suggestion,
  type TripPoint,
} from "./types";

// Routes de l'API Client v1 utilisées par l'accueil et la commande (docs/api/client-v1.md §2 à §5 et §7).
// Aucun identifiant de compte dans les corps : le serveur lit le compte dans le jeton.

export function endpoints(api: ClientApi) {
  return {
    async savedPlacesMax(): Promise<number> {
      return parseConfigSavedMax(await api.request("GET", "/api/client/config"));
    },

    async autocomplete(input: string, sessionToken: string, near?: { lat: number; lng: number }): Promise<Suggestion[]> {
      return parseSuggestions(await api.request("POST", "/api/client/places/autocomplete", { body: { input, sessionToken, ...(near ? { near } : {}) } }));
    },

    async placeDetails(placeId: string, sessionToken: string): Promise<TripPoint> {
      return parsePlaceDetails(await api.request("POST", "/api/client/places/details", { body: { placeId, sessionToken } }));
    },

    /** Adresse de départ depuis la position (format accepté par le devis). Erreurs : out_of_area, place_not_found, maps_unavailable. */
    async reverse(lat: number, lng: number): Promise<TripPoint> {
      return parseReversePlace(await api.request("GET", "/api/client/places/reverse", { query: { lat: lat.toFixed(6), lng: lng.toFixed(6) } }));
    },

    async quote(depart: TripPoint, arrivee: TripPoint, when: QuoteWhen): Promise<Quote> {
      const point = (p: TripPoint) => ({ address: p.address, lat: p.lat, lng: p.lng });
      return parseQuote(await api.request("POST", "/api/client/quote", { body: { depart: point(depart), arrivee: point(arrivee), when, service: "transfer" } }));
    },

    async order(input: { quoteId: string; note?: string; luggage?: number; expectedTotalCents: number }): Promise<OrderStarted> {
      const body: Record<string, unknown> = { quoteId: input.quoteId, expectedTotalCents: input.expectedTotalCents };
      if (input.note) body.note = input.note;
      if (input.luggage) body.luggage = input.luggage;
      return parseOrderStarted(await api.request("POST", "/api/client/orders", { body }));
    },

    async savedPlaces(): Promise<SavedPlace[]> {
      return parseSavedPlaces(await api.request("GET", "/api/client/saved-places"));
    },

    async saveSavedPlace(input: { kind: SavedPlaceKind; label: string; point: TripPoint }): Promise<SavedPlace> {
      const body = { kind: input.kind, label: input.label, address: input.point.address, lat: input.point.lat, lng: input.point.lng };
      const raw = (await api.request("POST", "/api/client/saved-places", { body })) as { place?: unknown };
      return parseSavedPlace(raw.place);
    },

    async deleteSavedPlace(id: string): Promise<void> {
      if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Identifiant de lieu invalide.");
      await api.request("DELETE", `/api/client/saved-places/${id}`);
    },
  };
}

export type ClientEndpoints = ReturnType<typeof endpoints>;
