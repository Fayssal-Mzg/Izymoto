import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { clientApi } from "../api/instance";
import { describeApiError } from "../api/errors";
import { createLatestGuard } from "../trip/requestGuard";
import { appendPage, type HistoryRide, type RideScope } from "./history";

// Liste paginée d'un onglet de « Mes courses » : première page à l'ouverture et à chaque retour sur l'écran
// (une course peut avoir changé d'état), pages suivantes à la demande. Une réponse périmée (changement d'onglet,
// nouvelle lecture) est ignorée.
export function useRideHistory(scope: RideScope) {
  const [rides, setRides] = useState<HistoryRide[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [moreLoading, setMoreLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guard = useRef(createLatestGuard()).current;
  const cursorRef = useRef<string | null>(null);
  const busyMore = useRef(false);

  const reload = useCallback(async () => {
    const id = guard.next();
    setLoading(true);
    try {
      const page = await clientApi.ridesPage(scope, null);
      if (!guard.isCurrent(id)) return;
      cursorRef.current = page.nextCursor;
      setRides(page.rides);
      setNextCursor(page.nextCursor);
      setError(null);
    } catch (e) {
      if (!guard.isCurrent(id)) return;
      setError(describeApiError(e));
      setRides((current) => current ?? []);
    } finally {
      if (guard.isCurrent(id)) setLoading(false);
    }
  }, [scope, guard]);

  const loadMore = useCallback(async () => {
    const cursor = cursorRef.current;
    if (!cursor || busyMore.current) return;
    busyMore.current = true;
    const id = guard.next();
    setMoreLoading(true);
    try {
      const page = await clientApi.ridesPage(scope, cursor);
      if (!guard.isCurrent(id)) return;
      cursorRef.current = page.nextCursor;
      setRides((current) => appendPage(current ?? [], page));
      setNextCursor(page.nextCursor);
      setError(null);
    } catch (e) {
      if (guard.isCurrent(id)) setError(describeApiError(e));
    } finally {
      busyMore.current = false;
      if (guard.isCurrent(id)) setMoreLoading(false);
    }
  }, [scope, guard]);

  // Changement d'onglet : liste vidée, première page demandée.
  useEffect(() => {
    setRides(null);
    setNextCursor(null);
    cursorRef.current = null;
    setError(null);
    void reload();
    return () => guard.invalidate();
  }, [reload, guard]);

  // Retour sur l'écran (détail, course, reçu) : relecture silencieuse de la première page.
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (first.current) {
        first.current = false;
        return;
      }
      void reload();
    }, [reload])
  );

  return { rides, nextCursor, loading, moreLoading, error, reload, loadMore };
}
