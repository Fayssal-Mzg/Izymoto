import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import { getFirebaseAuth } from "@izymoto/shared";
import { clientApi } from "../api/instance";
import { describeApiError } from "../api/errors";
import type { Suggestion, TripPoint } from "../api/types";
import { createDebouncer, createLatestGuard } from "./requestGuard";
import { departKeyToResolve, type Position } from "./departState";
import { getDraft, setDraft, subscribeDraft } from "./draft";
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

/**
 * Rejoue un ancien enregistrement sans référence (lieu enregistré, dernière adresse) : autocomplétion sur son
 * adresse puis détails du premier résultat, pour obtenir un `placeId` que le serveur relit lui-même. Renvoie
 * null si rien ne correspond ; les erreurs réseau sont propagées (message affichable via describeApiError).
 */
export async function ensureRef(point: TripPoint): Promise<TripPoint | null> {
  if (point.ref) return point;
  const token = newToken();
  const [first] = await clientApi.autocomplete(point.address.slice(0, 200), token);
  if (!first) return null;
  const found = await clientApi.placeDetails(first.placeId, token);
  return { ...found, name: point.name ?? found.name };
}

export type DevicePointResult = { point: TripPoint; message: null } | { point: null; message: string };

// Adresse de départ issue de la position : géocodage inverse du serveur (D-034 : le devis reçoit le `reverseId`).
// Plus de repli sur le géocodeur du téléphone : serveur indisponible = message court, pas de devis.
export async function resolveDevicePoint(position: { latitude: number; longitude: number }): Promise<DevicePointResult> {
  try {
    const place = await clientApi.reverse(position.latitude, position.longitude);
    return { point: place, message: null };
  } catch (error) {
    return { point: null, message: describeApiError(error) };
  }
}

// Départ pré-rempli dès l'ouverture : adresse exacte de la position (géocodage inverse du serveur). Ne remplace jamais
// un départ déjà choisi ; une position déjà tentée n'est pas relancée. Échec : message court, départ laissé vide.
export function useAutoDepart(position: Position | null) {
  const [resolving, setResolving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const lastKey = useRef<string | null>(null);
  const busy = useRef(false);
  const hasDepart = useDraft().depart !== null;

  useEffect(() => {
    const key = departKeyToResolve({ hasDepart, position, lastKey: lastKey.current, busy: busy.current });
    if (!key || !position) return;
    lastKey.current = key;
    busy.current = true;
    setResolving(true);
    void resolveDevicePoint(position).then(({ point, message: failure }) => {
      busy.current = false;
      setResolving(false);
      if (!point) {
        setMessage(failure);
        return;
      }
      setMessage(null);
      if (!getDraft().depart) setDraft({ depart: point });
    });
  }, [hasDepart, position]);

  return { resolving, message };
}
