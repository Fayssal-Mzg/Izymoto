import type { ClientApi } from "./client";
import { ClientApiError } from "./errors";
import { parseCancelQuote, parseCancelResult, type CancelQuote, type CancelResult } from "../ride/cancelFlow";
import { isRideId, parseRide, parseRideList, type RideSummary, type RideView } from "../ride/ride";
import { parseShareLink, type ShareLink } from "../ride/share";
import { pageQuery, parseRidePage, type RidePage, type RideScope } from "../ride/history";
import { parseConfigReviewUrl, parseRatingResult, ratingBody, type RatingResult } from "../ride/rating";
import { parseReceipt, type Receipt } from "../ride/receipt";
import {
  parseConfigSavedMax,
  parseOrderFinalized,
  parseOrderStarted,
  parsePlaceDetails,
  parseReversePlace,
  parseQuote,
  parseSavedPlace,
  parseSavedPlaces,
  parseSuggestions,
  readPlaceRef,
  type OrderFinalized,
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

    /** Départ depuis la position : renvoie un `reverseId` (valable 1 h, lié au compte) pour le devis. Erreurs : out_of_area, place_not_found, maps_unavailable, daily_limit. */
    async reverse(lat: number, lng: number): Promise<TripPoint> {
      return parseReversePlace(await api.request("GET", "/api/client/places/reverse", { query: { lat: lat.toFixed(6), lng: lng.toFixed(6) } }));
    },

    async quote(depart: TripPoint, arrivee: TripPoint, when: QuoteWhen): Promise<Quote> {
      // D-034 : seules des références partent au serveur, jamais d'adresse ni de coordonnées.
      const point = (p: TripPoint) => {
        const ref = readPlaceRef(p.ref);
        if (!ref) throw new ClientApiError(0, "invalid_address", "Adresse invalide. Choisissez une adresse dans la liste.");
        return ref;
      };
      return parseQuote(await api.request("POST", "/api/client/quote", { body: { depart: point(depart), arrivee: point(arrivee), when, service: "transfer" } }));
    },

    async order(input: { quoteId: string; note?: string; luggage?: number; expectedTotalCents: number }): Promise<OrderStarted> {
      const body: Record<string, unknown> = { quoteId: input.quoteId, expectedTotalCents: input.expectedTotalCents };
      if (input.note) body.note = input.note;
      if (input.luggage) body.luggage = input.luggage;
      return parseOrderStarted(await api.request("POST", "/api/client/orders", { body }));
    },

    /** Après la confirmation de la PaymentSheet : crée la réservation si le paiement est autorisé (idempotent, corps vide). */
    async finalizeOrder(orderId: string): Promise<OrderFinalized> {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(orderId)) throw new Error("Identifiant de commande invalide.");
      return parseOrderFinalized(await api.request("POST", `/api/client/orders/${orderId}/finalize`, { body: {} }));
    },

    /**
     * Autorisation d'envoi d'un SMS (plafonds par numéro, appareil et compte tenus par le serveur, M4b2). À appeler
     * AVANT chaque envoi. Erreurs : country_not_allowed, invalid_phone, resend_too_soon, number_*_limit, device_*, account_*.
     */
    async phoneAuthorize(phoneNumber: string, deviceId: string): Promise<{ alreadyVerified: boolean }> {
      const raw = (await api.request("POST", "/api/client/phone/authorize", { body: { phoneNumber, deviceId } })) as { alreadyVerified?: unknown };
      return { alreadyVerified: raw.alreadyVerified === true };
    },

    /** Le serveur lit le numéro vérifié dans le jeton Firebase (rafraîchi après le rattachement) : aucun numéro n'est envoyé. */
    async phoneConfirm(): Promise<{ phoneNumber: string }> {
      const raw = (await api.request("POST", "/api/client/phone/confirm", { body: {} })) as { verified?: unknown; phoneNumber?: unknown };
      if (raw.verified !== true || typeof raw.phoneNumber !== "string") throw new Error("Réponse inattendue du serveur.");
      return { phoneNumber: raw.phoneNumber };
    },

    /** Course du compte (§6) : statut, fiche chauffeur, position et heure d'arrivée estimée fournies par le serveur. */
    async ride(id: string): Promise<RideView> {
      if (!isRideId(id)) throw new Error("Identifiant de course invalide.");
      return parseRide(await api.request("GET", `/api/client/rides/${id}`));
    },

    /** Courses à venir du compte (reprise au lancement). */
    async upcomingRides(limit = 10): Promise<RideSummary[]> {
      return parseRideList(await api.request("GET", "/api/client/rides", { query: { scope: "upcoming", limit } }));
    },

    /** Aperçu des frais d'annulation (`dryRun`) : aucune écriture. */
    async cancelPreview(id: string): Promise<CancelQuote> {
      if (!isRideId(id)) throw new Error("Identifiant de course invalide.");
      return parseCancelQuote(await api.request("POST", `/api/client/rides/${id}/cancel`, { body: { dryRun: true } }));
    },

    /** Annulation : `expectedFeeCents` = frais affichés au client (le serveur refuse `fee_changed` s'ils diffèrent). */
    async cancelRide(id: string, expectedFeeCents: number): Promise<CancelResult> {
      if (!isRideId(id)) throw new Error("Identifiant de course invalide.");
      return parseCancelResult(await api.request("POST", `/api/client/rides/${id}/cancel`, { body: { expectedFeeCents } }));
    },

    /** Lien de partage du trajet (`/t/{jeton}`). */
    async shareRide(id: string): Promise<ShareLink> {
      if (!isRideId(id)) throw new Error("Identifiant de course invalide.");
      return parseShareLink(await api.request("POST", `/api/client/rides/${id}/share`, { body: {} }));
    },

    /** Lien d'avis Google fourni par le serveur (https seulement) ; null s'il n'est pas configuré. */
    async googleReviewUrl(): Promise<string | null> {
      return parseConfigReviewUrl(await api.request("GET", "/api/client/config"));
    },

    /** Une page de « Mes courses » (§6) : `cursor` = `nextCursor` de la page précédente. */
    async ridesPage(scope: RideScope, cursor: string | null): Promise<RidePage> {
      return parseRidePage(await api.request("GET", "/api/client/rides", { query: pageQuery(scope, cursor) }));
    },

    /** Note de la course terminée (une seule fois, le serveur refuse `already_rated`). Aucun identifiant de compte dans le corps. */
    async rateRide(id: string, stars: number, comment: string): Promise<RatingResult> {
      if (!isRideId(id)) throw new Error("Identifiant de course invalide.");
      return parseRatingResult(await api.request("POST", `/api/client/rides/${id}/rating`, { body: ratingBody(stars, comment) }));
    },

    /** Reçu (pas une facture) d'une course terminée payée ou annulée avec frais. */
    async receipt(id: string): Promise<Receipt> {
      if (!isRideId(id)) throw new Error("Identifiant de course invalide.");
      return parseReceipt(await api.request("GET", `/api/client/rides/${id}/receipt`));
    },

    async savedPlaces(): Promise<SavedPlace[]> {
      return parseSavedPlaces(await api.request("GET", "/api/client/saved-places"));
    },

    async saveSavedPlace(input: { kind: SavedPlaceKind; label: string; point: TripPoint }): Promise<SavedPlace> {
      const body = { kind: input.kind, label: input.label, address: input.point.address, lat: input.point.lat, lng: input.point.lng };
      const raw = (await api.request("POST", "/api/client/saved-places", { body })) as { place?: unknown };
      return parseSavedPlace(raw.place);
    },

    /** Renomme un lieu (le serveur exige les mêmes champs : ceux du lieu tel que le serveur l'a donné). */
    async renameSavedPlace(place: SavedPlace, label: string): Promise<SavedPlace> {
      if (!/^[A-Za-z0-9_-]+$/.test(place.id)) throw new Error("Identifiant de lieu invalide.");
      const body = { kind: place.kind, label, address: place.address, lat: place.lat, lng: place.lng };
      const raw = (await api.request("PUT", `/api/client/saved-places/${place.id}`, { body })) as { place?: unknown };
      return parseSavedPlace(raw.place);
    },

    async deleteSavedPlace(id: string): Promise<void> {
      if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Identifiant de lieu invalide.");
      await api.request("DELETE", `/api/client/saved-places/${id}`);
    },
  };
}

export type ClientEndpoints = ReturnType<typeof endpoints>;
