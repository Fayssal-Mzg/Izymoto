import { useCallback, useEffect, useRef, useState } from "react";
import { clientApi } from "../api/instance";
import { describeApiError } from "../api/errors";
import type { Quote, QuoteWhen, TripPoint } from "../api/types";
import { formatCents } from "./format";
import { priceChangeNotice, quoteExpired, refreshDelayMs } from "./quoteState";

const DEBOUNCE_MS = 500;

// Devis du serveur pour le trajet et le moment choisis. Renouvelé en silence avant l'expiration ; le prix affiché
// est toujours celui du dernier devis du serveur.
export function useQuote(depart: TripPoint, arrivee: TripPoint, when: QuoteWhen) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const counter = useRef(0);
  const current = useRef<Quote | null>(null);
  const whenKey = when.mode === "later" ? `later:${when.at}` : "now";

  const load = useCallback(
    async (silent: boolean) => {
      const id = ++counter.current;
      if (!silent) {
        setLoading(true);
        setNotice(null);
      }
      try {
        const next = await clientApi.quote(depart, arrivee, when);
        if (id !== counter.current) return;
        if (silent) setNotice(priceChangeNotice(current.current?.price?.totalCents ?? null, next.price?.totalCents ?? null, formatCents));
        current.current = next;
        setQuote(next);
        setError(null);
      } catch (e) {
        if (id !== counter.current) return;
        if (!silent) {
          current.current = null;
          setQuote(null);
        }
        setError(describeApiError(e));
      } finally {
        if (id === counter.current) setLoading(false);
      }
    },
    [depart, arrivee, whenKey]
  );

  useEffect(() => {
    setQuote(null);
    current.current = null;
    const timer = setTimeout(() => void load(false), when.mode === "later" ? DEBOUNCE_MS : 0);
    return () => {
      clearTimeout(timer);
      counter.current++;
    };
  }, [load]);

  // Renouvellement silencieux avant l'expiration.
  useEffect(() => {
    const delay = refreshDelayMs(quote?.expiresAt ?? null, Date.now());
    if (delay === null) return;
    const timer = setTimeout(() => void load(true), delay);
    return () => clearTimeout(timer);
  }, [quote, load]);

  const isExpired = useCallback(() => quoteExpired(current.current?.expiresAt ?? null, Date.now()), []);

  return { quote, loading, error, notice, setNotice, reload: load, isExpired };
}
