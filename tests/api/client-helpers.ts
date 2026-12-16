import { Timestamp } from "firebase-admin/firestore";
import { detailsCache } from "@/lib/client/mapsCache";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { createAuthUser, seedUserDoc } from "./helpers";
import { toE164 } from "@/lib/phone/e164";

// Aides communes des tests de l'appli Client (lot M4a).

export const db = () => getAdminFirestore();
let n = 0;
export const uniqueEmail = (p: string) => `${p}-${++n}-${Date.now()}@test.dev`;

export interface TestClient {
  uid: string;
  token: string;
  email: string;
}

// Compte client : jeton réel de l'émulateur Auth, profil `users/{uid}` avec téléphone.
export async function mkClient(label: string, over: Record<string, unknown> = {}): Promise<TestClient> {
  const u = await createAuthUser(uniqueEmail(label));
  const phoneNumber = typeof over.phoneNumber === "string" ? over.phoneNumber : "+33612345678";
  await seedUserDoc(u.uid, {
    uid: u.uid, email: u.email, displayName: `Client ${label}`, phoneNumber, phoneVerified: true, phoneVerifiedNumber: toE164(phoneNumber) ?? phoneNumber,
    role: "client", isAdmin: false, ...over,
  });
  return { uid: u.uid, token: u.idToken, email: u.email };
}

export async function seedDriver(uid: string, over: Record<string, unknown> = {}): Promise<void> {
  await db().collection("drivers").doc(uid).set({
    uid, status: "active", availability: "online", firstName: "Karim", lastName: "Bensalah", phone: "+33698765432",
    moto: { brand: "Honda", model: "Gold Wing", color: "Noir", plate: "AB-123-CD", year: 2022 },
    ...over,
  });
}

// Interception des appels Google (Places, Routes) ; le reste passe par le vrai fetch (émulateur Auth).
export type GoogleCall = { url: string; init: RequestInit; body: any };
export function installGoogleMock(handler: (call: GoogleCall, index: number) => Response | Promise<Response>) {
  const realFetch = globalThis.fetch;
  const calls: GoogleCall[] = [];
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const known = knownPlaceResponse(url);
    if (known) return known;
    if (url.startsWith("https://places.googleapis.com/") || url.startsWith("https://routes.googleapis.com/") || url.startsWith("https://maps.googleapis.com/")) {
      const call = { url, init: init ?? {}, body: init?.body ? JSON.parse(String(init.body)) : null };
      calls.push(call);
      return handler(call, calls.length);
    }
    return realFetch(input, init);
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = realFetch; } };
}

export const POLY = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";
export const routesOk = (distanceMeters = 20000, duration = "1200s") =>
  new Response(JSON.stringify({ routes: [{ polyline: { encodedPolyline: POLY }, distanceMeters, duration }] }), { status: 200 });

// Adresses cohérentes avec leurs coordonnées (zones de lib/pricing). Depuis D-034 le devis ne lit que
// `placeId` : adresse et coordonnées sont celles que le serveur relit (réponse Places simulée ci-dessous).
const RAW_PLACES = {
  rivoli: { address: "10 Rue de Rivoli, 75001 Paris", lat: 48.8556, lng: 2.3606 },
  gareNord: { address: "18 Rue de Dunkerque, 75010 Paris", lat: 48.8809, lng: 2.3553 },
  paris15: { address: "20 Rue de la Convention, 75015 Paris", lat: 48.8421, lng: 2.2912 },
  orly: { address: "Aéroport d'Orly, 94390 Orly", lat: 48.7262, lng: 2.3652 },
  cdg: { address: "Aéroport Paris-Charles de Gaulle, 95700 Roissy-en-France", lat: 49.0097, lng: 2.5479 },
  defense: { address: "Parvis de La Défense, 92800 Puteaux", lat: 48.892, lng: 2.236 },
  disney: { address: "Disneyland Paris, 77700 Chessy", lat: 48.8722, lng: 2.7758 },
  versailles: { address: "Château de Versailles, 78000 Versailles", lat: 48.8049, lng: 2.1204 },
  nanterre: { address: "Place de la Boule, 92000 Nanterre", lat: 48.8924, lng: 2.2066 },
  beauvais: { address: "Aéroport de Paris-Beauvais, 60000 Tillé", lat: 49.4544, lng: 2.1128 },
} as const;
type RawKey = keyof typeof RAW_PLACES;
export const PLACES = Object.fromEntries(
  (Object.keys(RAW_PLACES) as RawKey[]).map((k) => [k, { ...RAW_PLACES[k], placeId: `ChIJtest_${k}` }])
) as { [K in RawKey]: (typeof RAW_PLACES)[K] & { placeId: string } };

// Lieux supplémentaires déclarés par un test (réponse Places simulée).
const EXTRA: Record<string, { address: string; lat: number; lng: number }> = {};
export function registerPlace(key: string, p: { address: string; lat: number; lng: number }) {
  EXTRA[`ChIJtest_x_${key}`] = p;
  return { ...p, placeId: `ChIJtest_x_${key}` };
}
// Préchauffe le cache des détails de lieu (le devis relit alors les lieux sans appel Google ni clé).
export function warmPlacesCache(): void {
  for (const p of Object.values(PLACES) as Array<{ placeId: string; address: string; lat: number; lng: number }>) {
    detailsCache.set(p.placeId, { placeId: p.placeId, name: p.address.split(",")[0], address: p.address, lat: p.lat, lng: p.lng, postalCode: /\b\d{5}\b/.exec(p.address)?.[0] ?? null });
  }
}
export function resetExtraPlaces(): void {
  for (const k of Object.keys(EXTRA)) delete EXTRA[k];
}

function knownPlaceResponse(url: string): Response | null {
  const m = /^https:\/\/places\.googleapis\.com\/v1\/places\/([^/?]+)/.exec(url);
  if (!m) return null;
  const id = decodeURIComponent(m[1]);
  const p = id.startsWith("ChIJtest_x_") ? EXTRA[id] : (Object.values(PLACES) as Array<{ placeId: string; address: string; lat: number; lng: number }>).find((x) => x.placeId === id);
  if (!p) return null;
  const cp = /\b\d{5}\b/.exec(p.address)?.[0];
  return new Response(JSON.stringify({
    id, displayName: { text: p.address.split(",")[0] }, formattedAddress: `${p.address}, France`,
    location: { latitude: p.lat, longitude: p.lng },
    addressComponents: cp ? [{ longText: cp, types: ["postal_code"] }] : [],
  }), { status: 200 });
}

// Course de test attribuée (document `bookings`).
export async function seedBooking(id: string, over: Record<string, unknown> = {}): Promise<void> {
  await db().collection("bookings").doc(id).set({
    userId: "u", status: "awaiting_driver", paymentStatus: "authorized", paymentMethod: "card", paymentId: "pi_seed",
    prix: 100, depart: PLACES.rivoli.address, arrivee: PLACES.orly.address,
    reservationDate: Timestamp.fromMillis(Date.now() + 3 * 3600_000), createdAt: Timestamp.now(),
    reservationId: "CMD-TEST", serverFinalized: true, ...over,
  });
}
