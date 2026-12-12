"use client";

import { GoogleMap, Marker, Polyline } from "@react-google-maps/api";
import { doc, onSnapshot, type Timestamp } from "firebase/firestore";
import { ArrowLeft, Loader2, MapPin, Navigation } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { auth, db } from "@/lib/firebaseConfig";
import {
  computeEta,
  decodePolyline,
  displayHeading,
  distanceToPolyline,
  interpolationDurationMs,
  isOffRoute,
  isStale,
  lerpAngle,
  lerpPoint,
  shouldJump,
  smoothSpeed,
  type Fix,
  type LatLng,
} from "@/lib/rides/tracking";
import { rideStep, trackingOpensAtMs } from "@/lib/rides/steps";

// Lot M3b : « Suivre ma course ». Le client lit sa course puis, tant qu'elle est suivie
// (assigned / in_progress), la dernière position du chauffeur (`rideLocations/{id}`,
// lisible par le seul client de la course). La fin du suivi est détectée par le statut
// de la course uniquement ; un refus de lecture (permission-denied) provoque de nouveaux essais. Avant `trackingOpensAt` (60 min avant le départ), la lecture est refusée
// par les règles : on ne s'abonne qu'à partir de cette heure et on affiche « Le suivi démarrera
// vers HH:MM » (lot M3d).

interface BookingView {
  userId?: string;
  status?: string;
  depart?: string;
  arrivee?: string;
  reservationDate?: unknown;
  trackingOpensAt?: unknown;
  driverEnRouteAt?: unknown;
  driverArrivedAt?: unknown;
  trackingRoute?: { phase?: string; polyline?: string; distanceMeters?: number; durationSeconds?: number };
}

interface Position extends Fix {
  tsMs: number;
  receivedAt: number;
  ageAtReceive: number;
}

const TRACKED = new Set(["assigned", "in_progress"]);
const ROUTE_RETRY_MS = 60_000;
const MAPS_WAIT_MS = 15_000;
// Lecture de la position refusée alors que la course est encore suivie (écart d'horloge à
// l'ouverture de la fenêtre, réseau, jeton) : nouvel essai toutes les 5 s, plafonné à 5 min.
const READ_RETRY_MS = 5_000;
const READ_RETRY_MAX = 60;
const TRACKING_LEAD_MS = 60 * 60_000;
const PARIS: LatLng = { lat: 48.8566, lng: 2.3522 };
const COLOR_LIVE = "#0F2730";
const COLOR_STALE = "#9CA3AF";

const END_MESSAGES: Record<string, { title: string; text: string }> = {
  completed_by_driver: { title: "Course terminée", text: "Votre chauffeur a terminé la course. Le suivi est arrêté." },
  completed: { title: "Course terminée", text: "Cette course est terminée. Le suivi est arrêté." },
  cancelled: { title: "Course annulée", text: "Cette course a été annulée. Le suivi est arrêté." },
  awaiting_driver: { title: "Recherche d'un chauffeur", text: "Le suivi démarrera dès qu'un chauffeur aura accepté votre course." },
  pending: { title: "Course en attente", text: "Le suivi sera disponible une fois la course confirmée et attribuée." },
  confirmed: { title: "Course confirmée", text: "Le suivi sera disponible une fois un chauffeur attribué." },
};

const STEP_HEADLINES = {
  accepted: "Votre chauffeur a accepté votre course.",
  en_route: "Votre chauffeur est en route vers vous.",
  arrived: "Votre chauffeur est arrivé au point de départ.",
  in_progress: "Vous êtes en route vers votre destination.",
} as const;

const mapsReady = () => typeof window !== "undefined" && !!window.google?.maps;

export default function SuiviCoursePage() {
  const params = useParams<{ id: string }>();
  const bookingId = typeof params?.id === "string" ? params.id : "";
  const { user, loading } = useAuth();
  const router = useRouter();

  const [booking, setBooking] = useState<BookingView | null>(null);
  const [bookingState, setBookingState] = useState<"loading" | "ok" | "missing">("loading");
  const [position, setPosition] = useState<Position | null>(null);
  const [positionUnavailable, setPositionUnavailable] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [routeFromApi, setRouteFromApi] = useState<{ phase: string; polyline: string; distanceMeters: number; durationSeconds: number } | null>(null);
  const [routesUnavailable, setRoutesUnavailable] = useState(false);
  const [offRoute, setOffRoute] = useState(false);
  const [destination, setDestination] = useState<LatLng | null>(null);
  const [mapsLoaded, setMapsLoaded] = useState(mapsReady);
  const [mapsFailed, setMapsFailed] = useState(false);
  const [follow, setFollow] = useState(true);
  const [readRetry, setReadRetry] = useState(0);
  const readFailures = useRef(0);

  const status = booking?.status ?? "";
  const tracked = TRACKED.has(status);
  const phase = status === "assigned" ? "pickup" : "dropoff";
  const step = rideStep(booking);

  // Fenêtre de partage : même logique que les règles (course démarrée -> ouverte ; sinon
  // trackingOpensAt ; sinon départ − 60 min ; sinon ouverte).
  const departureMs = (booking?.reservationDate as { toMillis?: () => number } | undefined)?.toMillis?.();
  const opensAtMs = trackingOpensAtMs(booking) ?? (typeof departureMs === "number" ? departureMs - TRACKING_LEAD_MS : null);
  const windowOpen = status === "in_progress" || opensAtMs === null || now >= opensAtMs;
  const listening = tracked && windowOpen;

  useEffect(() => {
    if (!loading && !user) router.push("/connexion");
  }, [loading, user, router]);

  // Course : sa propre réservation seulement (règle Firestore) ; sinon « introuvable ».
  useEffect(() => {
    if (!user || !bookingId) return;
    const unsubscribe = onSnapshot(
      doc(db, "bookings", bookingId),
      (snap) => {
        if (!snap.exists() || snap.data()?.userId !== user.uid) {
          setBooking(null);
          setBookingState("missing");
          return;
        }
        setBooking(snap.data() as BookingView);
        setBookingState("ok");
      },
      () => {
        setBooking(null);
        setBookingState("missing");
      }
    );
    return unsubscribe;
  }, [user, bookingId]);

  // Nouvelle fenêtre de partage : le compteur d'essais repart de zéro.
  useEffect(() => {
    readFailures.current = 0;
    setPositionUnavailable(false);
  }, [opensAtMs]);

  // Position : écoutée seulement tant que la course est suivie ET la fenêtre ouverte. La fin du
  // suivi vient du statut de la course, jamais d'un refus de lecture : un refus déclenche de
  // nouveaux essais. Se réabonne si trackingOpensAt change.
  useEffect(() => {
    if (!user || !bookingId || !listening) {
      setPosition(null);
      setPositionUnavailable(false);
      readFailures.current = 0;
      return;
    }
    let first = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = onSnapshot(
      doc(db, "rideLocations", bookingId),
      (snap) => {
        readFailures.current = 0;
        setPositionUnavailable(false);
        const d = snap.data();
        if (!snap.exists() || !d) {
          setPosition(null);
          return;
        }
        const tsMs = (d.ts as Timestamp | null)?.toMillis?.() ?? 0;
        const receivedAt = Date.now();
        if (typeof d.lat !== "number" || typeof d.lng !== "number" || !tsMs) return;
        setPosition((previous) => {
          if (previous && previous.tsMs === tsMs) return previous;
          const ageAtReceive = first ? Math.max(0, receivedAt - tsMs) : 0;
          first = false;
          return {
            lat: d.lat,
            lng: d.lng,
            heading: typeof d.heading === "number" ? d.heading : null,
            speed: typeof d.speed === "number" ? d.speed : null,
            accuracy: typeof d.accuracy === "number" ? d.accuracy : null,
            tsMs,
            receivedAt,
            ageAtReceive,
          };
        });
      },
      () => {
        setPosition(null);
        readFailures.current += 1;
        if (readFailures.current > READ_RETRY_MAX) {
          setPositionUnavailable(true);
          return;
        }
        retryTimer = setTimeout(() => setReadRetry((n) => n + 1), READ_RETRY_MS);
      }
    );
    return () => {
      unsubscribe();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [user, bookingId, listening, opensAtMs, readRetry]);

  // Horloge d'une seconde : âge de la position, heure d'arrivée, rythme des demandes d'itinéraire.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Chargement de Google Maps (déjà chargé par GoogleMapsProvider) : attente bornée.
  useEffect(() => {
    if (mapsLoaded) return;
    const started = Date.now();
    const t = setInterval(() => {
      if (mapsReady()) {
        setMapsLoaded(true);
        clearInterval(t);
      } else if (Date.now() - started > MAPS_WAIT_MS) {
        setMapsFailed(true);
        clearInterval(t);
      }
    }, 500);
    return () => clearInterval(t);
  }, [mapsLoaded]);

  // Itinéraire : celui du cache de la course (lu avec la course), sinon la réponse de la route.
  const cached = booking?.trackingRoute;
  const routeData =
    cached?.phase === phase && cached.polyline
      ? { polyline: cached.polyline, distanceMeters: cached.distanceMeters ?? 0, durationSeconds: cached.durationSeconds ?? 0 }
      : routeFromApi?.phase === phase
        ? routeFromApi
        : null;
  const routePoints = useMemo(() => (routeData ? decodePolyline(routeData.polyline) : []), [routeData?.polyline]); // eslint-disable-line react-hooks/exhaustive-deps
  const hasRoute = routePoints.length >= 2;

  // Déviation : deux relevés précis de suite à plus de 150 m de l'itinéraire.
  const recentDistances = useRef<Array<{ distance: number; accuracy: number | null | undefined }>>([]);
  useEffect(() => {
    if (!position || !hasRoute) {
      recentDistances.current = [];
      setOffRoute(false);
      return;
    }
    recentDistances.current = [
      ...recentDistances.current.slice(-1),
      { distance: distanceToPolyline(position, routePoints), accuracy: position.accuracy },
    ];
    setOffRoute(isOffRoute(recentDistances.current));
  }, [position, hasRoute, routePoints]);

  // Demande d'itinéraire au serveur : au plus une par minute côté page (le serveur impose
  // aussi ses plafonds). 503 = pas de clé configurée : on se contente de l'estimation.
  const lastRequest = useRef(0);
  const inFlight = useRef(false);
  const requestRoute = useCallback(
    async (reroute: boolean) => {
      const current = auth.currentUser;
      if (!current || inFlight.current) return;
      inFlight.current = true;
      lastRequest.current = Date.now();
      try {
        const res = await fetch("/api/rides/tracking-route", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${await current.getIdToken()}` },
          body: JSON.stringify({ bookingId, ...(reroute ? { reroute: true } : {}) }),
        });
        if (res.status === 503) {
          setRoutesUnavailable(true);
          return;
        }
        if (res.ok) {
          const json = await res.json();
          if (json?.route?.polyline) setRouteFromApi(json.route);
        }
      } catch {
        // Réseau coupé : nouvel essai dans une minute, l'estimation reste affichée.
      } finally {
        inFlight.current = false;
      }
    },
    [bookingId]
  );
  useEffect(() => {
    if (!tracked || !position || routesUnavailable || inFlight.current) return;
    const needed = !hasRoute || offRoute;
    if (needed && now - lastRequest.current >= ROUTE_RETRY_MS) void requestRoute(hasRoute && offRoute);
  }, [now, tracked, position, routesUnavailable, hasRoute, offRoute, requestRoute]);

  // Destination géocodée côté navigateur, seulement pour l'estimation à vol d'oiseau
  // (sans itinéraire). Aucune adresse n'est envoyée ailleurs qu'à Google Maps, déjà utilisé par le site.
  const destinationAddress = listening ? (phase === "pickup" ? booking?.depart : booking?.arrivee) : undefined;
  useEffect(() => {
    setDestination(null);
    if (!mapsLoaded || !destinationAddress) return;
    let cancelled = false;
    new window.google.maps.Geocoder().geocode({ address: destinationAddress, region: "fr" }, (results, geoStatus) => {
      const loc = geoStatus === "OK" ? results?.[0]?.geometry.location : null;
      if (!cancelled && loc) setDestination({ lat: loc.lat(), lng: loc.lng() });
    });
    return () => {
      cancelled = true;
    };
  }, [mapsLoaded, destinationAddress]);

  // Moyenne lissée des vitesses observées.
  const speedRef = useRef<{ value: number | null; samples: number }>({ value: null, samples: 0 });
  const [smoothed, setSmoothed] = useState(speedRef.current);
  useEffect(() => {
    if (!position) {
      speedRef.current = { value: null, samples: 0 };
      setSmoothed(speedRef.current);
      return;
    }
    speedRef.current = smoothSpeed(speedRef.current, position.speed);
    setSmoothed(speedRef.current);
  }, [position]);

  const ageMs = position ? position.ageAtReceive + (now - position.receivedAt) : 0;
  const stale = position ? isStale(ageMs) : false;

  const eta = useMemo(() => {
    if (!position || !tracked) return null;
    return computeEta({
      position,
      route: hasRoute && routeData ? { points: routePoints, distanceMeters: routeData.distanceMeters, durationSeconds: routeData.durationSeconds } : null,
      destination: hasRoute ? null : destination,
      smoothedSpeed: smoothed,
      nowMs: Math.floor(now / 15_000) * 15_000,
    });
  }, [position, tracked, hasRoute, routeData, routePoints, destination, smoothed, now]);

  // --- Marqueur animé (impératif : pas de rendu React à chaque image) ---
  const markerRef = useRef<google.maps.Marker | null>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const anim = useRef<{
    from: LatLng; to: LatLng; headingFrom: number | null; headingTo: number | null;
    start: number; duration: number; shown: LatLng | null; shownHeading: number | null;
    lastFix: Fix | null; lastTs: number; lastHeading: number | null;
  }>({ from: PARIS, to: PARIS, headingFrom: null, headingTo: null, start: 0, duration: 1, shown: null, shownHeading: null, lastFix: null, lastTs: 0, lastHeading: null });
  const staleRef = useRef(false);
  staleRef.current = stale;
  const followRef = useRef(true);
  followRef.current = follow;

  const paintMarker = useCallback(() => {
    const marker = markerRef.current;
    const a = anim.current;
    if (!marker || !a.shown || !window.google?.maps) return;
    marker.setVisible(true);
    marker.setPosition(a.shown);
    marker.setIcon(
      a.shownHeading === null
        ? { path: window.google.maps.SymbolPath.CIRCLE, scale: 8, fillColor: staleRef.current ? COLOR_STALE : COLOR_LIVE, fillOpacity: 1, strokeColor: "#fff", strokeWeight: 2 }
        : { path: window.google.maps.SymbolPath.FORWARD_CLOSED_ARROW, scale: 6, rotation: a.shownHeading, fillColor: staleRef.current ? COLOR_STALE : COLOR_LIVE, fillOpacity: 1, strokeColor: "#fff", strokeWeight: 2 }
    );
  }, []);

  // Nouvelle position reçue : on prépare l'animation depuis l'affichage actuel.
  useEffect(() => {
    const a = anim.current;
    if (!position) {
      a.shown = null;
      a.lastFix = null;
      a.lastTs = 0;
      markerRef.current?.setVisible(false);
      return;
    }
    const target: LatLng = { lat: position.lat, lng: position.lng };
    const heading = displayHeading(a.lastFix, position, a.lastHeading);
    a.lastHeading = heading;
    if (!a.shown || shouldJump(a.shown, target, a.lastTs, position.tsMs)) {
      a.shown = target;
      a.shownHeading = heading;
      a.from = a.to = target;
      a.headingFrom = a.headingTo = heading;
      a.start = 0;
    } else {
      a.from = a.shown;
      a.headingFrom = a.shownHeading;
      a.to = target;
      a.headingTo = heading;
      a.start = performance.now();
      a.duration = interpolationDurationMs(a.lastTs, position.tsMs);
    }
    a.lastFix = position;
    a.lastTs = position.tsMs;
    paintMarker();
    if (followRef.current && mapRef.current) mapRef.current.panTo(target);
  }, [position, paintMarker]);

  // Boucle d'animation (requestAnimationFrame) : interpolation de la position et du cap.
  useEffect(() => {
    if (!position) return;
    let frame = 0;
    const tick = (t: number) => {
      const a = anim.current;
      if (a.start > 0 && a.shown) {
        const k = Math.min(1, (t - a.start) / a.duration);
        a.shown = lerpPoint(a.from, a.to, k);
        a.shownHeading = a.headingFrom !== null && a.headingTo !== null ? lerpAngle(a.headingFrom, a.headingTo, k) : a.headingTo;
        paintMarker();
        if (k >= 1) a.start = 0;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [position !== null, paintMarker]); // eslint-disable-line react-hooks/exhaustive-deps

  // Grisé quand la position a plus de 30 s.
  useEffect(() => {
    paintMarker();
  }, [stale, paintMarker]);

  const onMapLoad = useCallback((map: google.maps.Map) => {
    mapRef.current = map;
    markerRef.current = new window.google.maps.Marker({ map, zIndex: 10, clickable: false });
    const a = anim.current;
    if (a.shown) {
      paintMarker();
      map.setCenter(a.shown);
    }
  }, [paintMarker]);
  const onMapUnmount = useCallback(() => {
    markerRef.current?.setMap(null);
    markerRef.current = null;
    mapRef.current = null;
  }, []);

  const path = useMemo(() => routePoints.map((p) => ({ lat: p.lat, lng: p.lng })), [routePoints]);

  // ---------------------------------------------------------------- affichage
  if (loading || !user || bookingState === "loading") {
    return (
      <main className="min-h-screen flex items-center justify-center bg-gray-50">
        <Loader2 className="h-6 w-6 animate-spin text-gray-500" aria-label="Chargement" />
      </main>
    );
  }

  if (bookingState === "missing" || !booking) {
    return (
      <Shell>
        <p className="text-gray-700">Cette course est introuvable.</p>
      </Shell>
    );
  }

  if (!tracked) {
    const end = END_MESSAGES[status] ?? { title: "Suivi terminé", text: "Le suivi de cette course est terminé." };
    return (
      <Shell>
        <h1 className="text-xl font-semibold mb-2">{end.title}</h1>
        <p className="text-gray-700">{end.text}</p>
      </Shell>
    );
  }

  const arrivalLabel = eta
    ? new Date(eta.arrivalMs).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
    : null;
  const kmLeft = eta ? (eta.remainingMeters / 1000).toFixed(eta.remainingMeters < 10_000 ? 1 : 0).replace(".", ",") : null;
  const center = position ? { lat: position.lat, lng: position.lng } : PARIS;

  return (
    <Shell wide>
      <h1 className="text-xl font-semibold mb-1">Suivre ma course</h1>
      <p className="text-sm text-gray-600 mb-4">{STEP_HEADLINES[step ?? "accepted"]}</p>

      <div className="rounded-xl border border-gray-200 bg-white p-4 mb-4" aria-live="polite">
        {!windowOpen && opensAtMs !== null ? (
          <p className="text-gray-700">
            Le suivi démarrera vers {new Date(opensAtMs).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}.
          </p>
        ) : step === "arrived" ? (
          <>
            <p className="text-lg font-semibold">Votre chauffeur vous attend au point de départ.</p>
            {stale && (
              <p className="mt-2 text-sm text-amber-700">
                Position non mise à jour depuis {Math.max(30, Math.round(ageMs / 1000))} s : le chauffeur est peut-être dans une zone sans réseau.
              </p>
            )}
          </>
        ) : !position ? (
          <p className="flex items-center gap-2 text-gray-700">
            <Loader2 className="h-4 w-4 animate-spin" />
            {positionUnavailable
              ? "Position momentanément indisponible. Rechargez la page pour réessayer."
              : "En attente de la position de votre chauffeur…"}
          </p>
        ) : (
          <>
            <p className="text-lg font-semibold">
              {arrivalLabel ? (
                <>
                  {phase === "pickup" ? "Arrivée du chauffeur vers" : "Arrivée estimée vers"} {arrivalLabel}
                  {eta?.approximate && <span className="ml-2 text-sm font-normal text-amber-700">(estimation approximative)</span>}
                </>
              ) : (
                "Heure d'arrivée en cours de calcul…"
              )}
            </p>
            {kmLeft && <p className="text-sm text-gray-600">Environ {kmLeft} km restants</p>}
            {stale && (
              <p className="mt-2 text-sm text-amber-700">
                Position non mise à jour depuis {Math.max(30, Math.round(ageMs / 1000))} s : le chauffeur est peut-être dans une zone sans réseau.
              </p>
            )}
          </>
        )}
      </div>

      {windowOpen && <div className="relative rounded-xl overflow-hidden border border-gray-200 bg-gray-100" style={{ height: "55vh", minHeight: 320 }}>
        {mapsLoaded ? (
          <>
            <GoogleMap
              mapContainerStyle={{ width: "100%", height: "100%" }}
              center={center}
              zoom={15}
              options={{ disableDefaultUI: true, zoomControl: true, gestureHandling: "greedy", clickableIcons: false }}
              onLoad={onMapLoad}
              onUnmount={onMapUnmount}
              onDragStart={() => setFollow(false)}
            >
              {hasRoute && <Polyline path={path} options={{ strokeColor: "#1F4252", strokeOpacity: 0.85, strokeWeight: 5, clickable: false }} />}
              {destination && !hasRoute && <Marker position={destination} clickable={false} />}
              {hasRoute && <Marker position={path[path.length - 1]} clickable={false} />}
            </GoogleMap>
            {!follow && position && (
              <button
                type="button"
                onClick={() => {
                  setFollow(true);
                  mapRef.current?.panTo({ lat: position.lat, lng: position.lng });
                }}
                className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-2 text-sm font-medium shadow border border-gray-200"
              >
                <Navigation className="h-4 w-4" /> Recentrer
              </button>
            )}
          </>
        ) : (
          <div className="h-full flex items-center justify-center p-6 text-center text-gray-600">
            {mapsFailed ? (
              <p className="flex items-center gap-2">
                <MapPin className="h-4 w-4" /> La carte n&apos;a pas pu être chargée. L&apos;heure d&apos;arrivée reste affichée ci-dessus.
              </p>
            ) : (
              <Loader2 className="h-5 w-5 animate-spin" aria-label="Chargement de la carte" />
            )}
          </div>
        )}
      </div>}
      <p className="mt-3 text-xs text-gray-500">
        La position de votre chauffeur n&apos;est partagée que pendant votre course, avec vous seul, et effacée à la fin.
      </p>
    </Shell>
  );
}

function Shell({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <main className="min-h-screen bg-gray-50 pt-24 pb-12 px-4">
      <div className={`mx-auto ${wide ? "max-w-3xl" : "max-w-xl"}`}>
        <Link href="/profil" className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-black mb-4">
          <ArrowLeft className="h-4 w-4" /> Mon profil
        </Link>
        <div className="bg-white rounded-lg shadow p-6">{children}</div>
      </div>
    </main>
  );
}
