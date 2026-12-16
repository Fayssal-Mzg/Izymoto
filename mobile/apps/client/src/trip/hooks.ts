import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import * as Location from "expo-location";
import { getFirebaseAuth } from "@izymoto/shared";
import { clientApi } from "../api/instance";
import { describeApiError } from "../api/errors";
import type { Suggestion, TripPoint } from "../api/types";
import { formatDeviceAddress } from "./deviceAddress";
import { shouldUseDeviceGeocoder } from "./deviceFallback";
import { createDebouncer, createLatestGuard } from "./requestGuard";
import { getDraft, subscribeDraft } from "./draft";
import { RECENTS_KEY, addRecent, parseRecents, serializeRecents } from "./recents";
import { AUTOCOMPLETE_DEBOUNCE_MS, makeSessionToken, searchableInput } from "./sessionToken";

export function useDraft() {
  return useSyncExternalStore(subscribeDraft, getDraft, getDraft);
}

const newToken = () => makeSessionToken(Crypto.getRandomBytes(32));

// Dernières adresses du compte (stockage local).
export function useRecents() {
  const [recents, setRecents] = useState<TripPoint[]>([]);
  const uid = getFirebaseAuth().currentUser?.uid;
  useEffect(() => {
    // Changement de compte (ou plus de compte) : la liste de l'ancien compte est vidée avant toute lecture.
    setRecents([]);
    if (!uid) return;
    let cancelled = false;
    void AsyncStorage.getItem(RECENTS_KEY + uid)
      .then((raw) => {
        if (!cancelled) setRecents(parseRecents(raw));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [uid]);
  const add = useCallback(
    (point: TripPoint) => {
      if (!uid) return;
      setRecents((current) => {
        const next = addRecent(current, point);
        void AsyncStorage.setItem(RECENTS_KEY + uid, serializeRecents(next)).catch(() => undefined);
        return next;
      });
    },
    [uid]
  );
  return { recents, add };
}

// Autocomplétion par le serveur : anti-rebond, réponses périmées ignorées, jeton de session renouvelé après un choix.
export function usePlaceSearch(input: string, near: { lat: number; lng: number } | null) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const token = useRef<string>(newToken());
  const guard = useRef(createLatestGuard()).current;
  const query = searchableInput(input);

  useEffect(() => {
    guard.invalidate();
    if (!query) {
      setSuggestions([]);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    const debouncer = createDebouncer(AUTOCOMPLETE_DEBOUNCE_MS);
    debouncer.run(() => {
      const id = guard.next();
      clientApi
        .autocomplete(query, token.current, near ?? undefined)
        .then((result) => {
          if (!guard.isCurrent(id)) return;
          setSuggestions(result);
          setError(null);
        })
        .catch((e: unknown) => {
          if (!guard.isCurrent(id)) return;
          setSuggestions([]);
          setError(describeApiError(e));
        })
        .finally(() => {
          if (guard.isCurrent(id)) setLoading(false);
        });
    });
    return () => {
      debouncer.cancel();
      guard.invalidate();
    };
    // `near` : position stable pendant la saisie ; volontairement hors dépendances pour ne pas relancer la recherche.
  }, [query]);

  const pick = useCallback(async (suggestion: Suggestion): Promise<TripPoint> => {
    const point = await clientApi.placeDetails(suggestion.placeId, token.current);
    token.current = newToken();
    return point;
  }, []);

  return { suggestions, loading, error, pick };
}

// Adresse de départ issue de la position : géocodage inverse du serveur (format exact du devis) ; géocodeur du
// téléphone seulement si le serveur répond `maps_unavailable`. Sinon null : le client saisit son départ.
export async function resolveDevicePoint(position: { latitude: number; longitude: number }): Promise<TripPoint | null> {
  try {
    const place = await clientApi.reverse(position.latitude, position.longitude);
    return { ...place, name: "Ma position" };
  } catch (error) {
    if (!shouldUseDeviceGeocoder(error)) return null;
  }
  try {
    const [first] = await Location.reverseGeocodeAsync(position);
    const address = formatDeviceAddress(first ? { streetNumber: first.streetNumber, street: first.street, postalCode: first.postalCode, city: first.city } : null);
    return address ? { address, lat: position.latitude, lng: position.longitude, name: "Ma position" } : null;
  } catch {
    return null;
  }
}
