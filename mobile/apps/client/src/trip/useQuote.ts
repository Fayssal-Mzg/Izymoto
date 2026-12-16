import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { clientApi } from "../api/instance";
import { ClientApiError, describeApiError } from "../api/errors";
import type { Quote, QuoteWhen, TripPoint } from "../api/types";
import { setDraft } from "./draft";
import { formatCents } from "./format";
import { resolveDevicePoint } from "./hooks";
import { priceChangeNotice, quoteExpired, refreshDelayMs } from "./quoteState";
import { createDebouncer, createLatestGuard } from "./requestGuard";

const DEBOUNCE_MS = 500;

// Devis du serveur pour le trajet et le moment choisis. Renouvelé en silence avant l'expiration (échéance calculée
// depuis la réception du devis) ; suspendu quand l'écran n'est plus au premier plan. Le prix affiché est toujours
// celui du dernier devis du serveur.
export function useQuote(depart: TripPoint, arrivee: TripPoint, when: QuoteWhen) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [receivedAt, setReceivedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const retriedReverse = useRef<string | null>(null);
  const [focused, setFocused] = useState(true);
  const guard = useRef(createLatestGuard()).current;
  const current = useRef<{ quote: Quote; receivedAt: number } | null>(null);
  const whenKey = when.mode === "later" ? `later:${when.at}` : "now";

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, [])
  );

  const load = useCallback(
    async (silent: boolean) => {
      const id = guard.next();
      if (!silent) {
        setLoading(true);
        setNotice(null);
      }
      try {
        const next = await clientApi.quote(depart, arrivee, when);
        if (!guard.isCurrent(id)) return;
        if (silent) setNotice(priceChangeNotice(current.current?.quote.price?.totalCents ?? null, next.price?.totalCents ?? null, formatCents));
        const at = Date.now();
        current.current = { quote: next, receivedAt: at };
        setQuote(next);
        setReceivedAt(at);
        setError(null);
        setErrorCode(null);
      } catch (e) {
        if (!guard.isCurrent(id)) return;
        // `reverseId` expiré (1 h) : une seule nouvelle lecture de la position, puis nouveau devis (le brouillon change).
        if (e instanceof ClientApiError && e.code === "invalid_address" && depart.ref && "reverseId" in depart.ref && retriedReverse.current !== depart.ref.reverseId) {
          retriedReverse.current = depart.ref.reverseId;
          const fresh = await resolveDevicePoint({ latitude: depart.lat, longitude: depart.lng });
          if (!guard.isCurrent(id)) return;
          if (fresh.point) {
            setDraft({ depart: { ...fresh.point, name: depart.name } });
            return;
          }
        }
        if (!silent) {
          current.current = null;
          setQuote(null);
          setReceivedAt(null);
        }
        setError(describeApiError(e));
        setErrorCode(e instanceof ClientApiError ? e.code : null);
      } finally {
        if (guard.isCurrent(id)) setLoading(false);
      }
    },
    // `when` est représenté par whenKey.
    [depart, arrivee, whenKey, guard]
  );

  const isExpired = useCallback(
    () => (current.current ? quoteExpired(current.current.quote.expiresAt, Date.now(), undefined, current.current.receivedAt) : false),
    []
  );

  // Nouveau trajet ou nouveau moment : devis demandé (après anti-rebond pour « plus tard »).
  useEffect(() => {
    setQuote(null);
    setReceivedAt(null);
    current.current = null;
    const debouncer = createDebouncer(when.mode === "later" ? DEBOUNCE_MS : 0);
    debouncer.run(() => void load(false));
    return () => {
      debouncer.cancel();
      guard.invalidate();
    };
  }, [load]);

  // Retour au premier plan : un devis périmé pendant l'absence est refait tout de suite.
  const wasAway = useRef(false);
  useEffect(() => {
    if (!focused) {
      wasAway.current = true;
      return;
    }
    if (wasAway.current) {
      wasAway.current = false;
      if (isExpired()) void load(true);
    }
  }, [focused, isExpired, load]);

  // Renouvellement silencieux avant l'expiration, seulement si l'écran est au premier plan.
  useEffect(() => {
    if (!focused || !quote || receivedAt === null) return;
    const delay = refreshDelayMs(quote.expiresAt, Date.now(), receivedAt);
    if (delay === null) return;
    const timer = setTimeout(() => void load(true), delay);
    return () => clearTimeout(timer);
  }, [quote, receivedAt, focused, load, isExpired]);

  return { quote, loading, error, errorCode, notice, setNotice, reload: load, isExpired };
}
