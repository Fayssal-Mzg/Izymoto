import { createHash, randomBytes } from "node:crypto";
import { Timestamp, FieldValue } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { fail } from "@/lib/client/route";
import { clientStatusOf, ownBooking, trackingOf, type ClientRideStatus } from "@/lib/client/rides";
import { rideStepLabel } from "@/lib/rides/steps";
import { consumeRate } from "@/lib/client/rateLimit";

// Partage du trajet (lot M4a). Jeton aléatoire de 256 bits ; seule son empreinte SHA-256 est
// stockée (`rideShares/{empreinte}`, Admin SDK seulement). Le lien est « vivant » tant que la
// course est en attente, acceptée ou en cours : mort dès qu'elle est terminée ou annulée. La page
// publique n'expose ni le nom, ni le téléphone du client, ni les adresses exactes.

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const SHAREABLE = new Set<ClientRideStatus>(["searching", "accepted", "driver_en_route", "driver_arrived", "in_progress"]);

// Limite de débit des pages publiques de suivi, par adresse IP hachée (jamais stockée en clair) : 30 lectures par minute.
// Renvoie le nombre de secondes à attendre, ou null si la lecture est permise. Une panne du compteur n'empêche pas la lecture.
export const PUBLIC_SHARE_MAX_PER_MIN = 30;
export async function publicShareRetryAfter(ip: string | null, nowMs: number = Date.now()): Promise<number | null> {
  // Adresse inconnue (jamais sur Vercel) : pas de limite plutôt qu'un compteur commun à tous les visiteurs.
  if (!ip) return null;
  const key = createHash("sha256").update(`public-share:${ip}`).digest("hex").slice(0, 32);
  try {
    return await consumeRate(`ip_${key}`, "share_public", PUBLIC_SHARE_MAX_PER_MIN, nowMs);
  } catch (err) {
    console.error("[share] compteur de débit indisponible:", err);
    return null;
  }
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://izymoto.com").replace(/\/+$/, "");
}

export async function createShare(uid: string, idRaw: unknown): Promise<{ url: string; token: string }> {
  const { id, b } = await ownBooking(uid, idRaw);
  const status = clientStatusOf(b) as ClientRideStatus;
  if (!SHAREABLE.has(status)) return fail(409, "not_shareable", "Cette course est terminée : le lien de partage n'est plus disponible.");
  const db = getAdminFirestore();
  const token = randomBytes(32).toString("base64url");
  const bookingRef = db.collection("bookings").doc(id);
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(bookingRef)).data();
    if (!cur || cur.userId !== uid) return fail(404, "not_found", "Course introuvable.");
    // Un nouveau lien remplace l'ancien (révoqué).
    if (typeof cur.shareId === "string") tx.delete(db.collection("rideShares").doc(cur.shareId));
    tx.set(db.collection("rideShares").doc(hashToken(token)), { bookingId: id, userId: uid, createdAt: Timestamp.now() });
    tx.update(bookingRef, { shareId: hashToken(token) });
  });
  return { url: `${siteUrl()}/t/${token}`, token };
}

export async function revokeShare(uid: string, idRaw: unknown): Promise<{ revoked: true }> {
  const { id, b } = await ownBooking(uid, idRaw);
  const db = getAdminFirestore();
  if (typeof b.shareId === "string") {
    await db.collection("rideShares").doc(b.shareId).delete();
    await db.collection("bookings").doc(id).update({ shareId: FieldValue.delete() });
  }
  return { revoked: true };
}

export interface PublicShareView {
  status: ClientRideStatus;
  stepLabel: string;
  driverFirstName: string | null;
  moto: { brand: string; model: string; color: string; plate: string } | null;
  etaAt: string | null;
  etaApproximate: boolean;
}

// Vue publique d'un lien ; null si le jeton est inconnu, révoqué, ou si la course est terminée ou annulée.
export async function publicShareView(token: unknown, nowMs: number = Date.now()): Promise<PublicShareView | null> {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const db = getAdminFirestore();
  const share = (await db.collection("rideShares").doc(hashToken(token)).get()).data();
  if (!share || typeof share.bookingId !== "string") return null;
  const b = (await db.collection("bookings").doc(share.bookingId).get()).data();
  if (!b || b.userId !== share.userId || b.shareId !== hashToken(token)) return null;
  const status = clientStatusOf(b);
  if (!status || !SHAREABLE.has(status)) return null;
  let driverFirstName: string | null = null;
  let moto: PublicShareView["moto"] = null;
  if (status !== "searching" && typeof b.driverId === "string" && b.driverId) {
    const d = (await db.collection("drivers").doc(b.driverId).get()).data();
    if (d && d.status !== "deleted") {
      driverFirstName = typeof d.firstName === "string" ? d.firstName.trim().slice(0, 60) || null : null;
      moto = { brand: String(d.moto?.brand ?? ""), model: String(d.moto?.model ?? ""), color: String(d.moto?.color ?? ""), plate: String(d.moto?.plate ?? "") };
    }
  }
  const tracking = status === "searching" ? null : await trackingOf(share.bookingId, b, nowMs);
  const labels: Record<string, string> = { searching: "Recherche d'un chauffeur" };
  return {
    status,
    stepLabel: rideStepLabel(b) ?? labels[status] ?? "En cours",
    driverFirstName,
    moto,
    etaAt: tracking?.eta?.arrivalAt ?? null,
    etaApproximate: tracking?.eta?.approximate ?? false,
  };
}
