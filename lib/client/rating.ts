import { Timestamp } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { fail } from "@/lib/client/route";
import { getPricingConfig, googleReviewUrl } from "@/lib/client/pricingConfig";
import { cleanText } from "@/lib/client/text";
import { clientStatusOf, ownBooking } from "@/lib/client/rides";

// Note d'une course (lot M4a, D-028) : 1 à 5 étoiles, commentaire facultatif, une seule note par
// course terminée. `ratings/{bookingId}` (Admin SDK ; lecture admin par règle) garde l'auteur ;
// les N dernières notes vivent dans `driverRatingStats/{driverId}` (serveur seulement). Le chauffeur
// ne reçoit que la moyenne (`drivers/{uid}.rating` : average, count, windowSize), sans auteur, sans
// note individuelle, et seulement à partir de 10 notes (MIN_RATINGS_PUBLISHED, D-036), puis toutes les 5 notes.

export const MIN_RATINGS_PUBLISHED = 10;
export const PUBLISH_EVERY = 5;

export interface RatingResult {
  rated: true;
  stars: number;
  suggestGoogleReview: boolean;
  googleReviewUrl: string | null;
}

export async function rateRide(uid: string, idRaw: unknown, body: Record<string, unknown>, now: Date = new Date()): Promise<RatingResult> {
  const stars = body.stars;
  if (typeof stars !== "number" || !Number.isInteger(stars) || stars < 1 || stars > 5) {
    return fail(400, "invalid_request", "La note doit être un entier de 1 à 5.");
  }
  let comment: string | null = null;
  if (body.comment !== undefined && body.comment !== null) {
    if (typeof body.comment !== "string" || body.comment.length > 500) return fail(400, "invalid_request", "Commentaire trop long (500 caractères au plus).");
    comment = cleanText(body.comment).trim() || null;
  }
  const { id, b } = await ownBooking(uid, idRaw);
  if (clientStatusOf(b) !== "completed") return fail(409, "not_completed", "Vous pourrez noter la course une fois terminée.");
  const config = await getPricingConfig(now.getTime());
  const windowSize = config.ratings.windowSize;
  const db = getAdminFirestore();
  const ratingRef = db.collection("ratings").doc(id);
  const driverId = typeof b.driverId === "string" && b.driverId ? b.driverId : null;
  const driverRef = driverId ? db.collection("drivers").doc(driverId) : null;
  const statsRef = driverId ? db.collection("driverRatingStats").doc(driverId) : null;

  await db.runTransaction(async (tx) => {
    const [existing, driverSnap, statsSnap] = await Promise.all([
      tx.get(ratingRef),
      driverRef ? tx.get(driverRef) : Promise.resolve(null),
      statsRef ? tx.get(statsRef) : Promise.resolve(null),
    ]);
    if (existing.exists) return fail(409, "already_rated", "Vous avez déjà noté cette course.");
    const t = Timestamp.fromDate(now);
    tx.create(ratingRef, { bookingId: id, driverId, userId: uid, stars, comment, createdAt: t });
    if (driverRef && driverSnap?.exists && statsRef) {
      const prev = statsSnap?.data()?.recent;
      const recent = (Array.isArray(prev) ? prev.filter((s: unknown) => typeof s === "number" && s >= 1 && s <= 5) : []).concat(stars).slice(-windowSize);
      const average = Math.round((recent.reduce((a: number, s: number) => a + s, 0) / recent.length) * 100) / 100;
      const total = (typeof statsSnap?.data()?.total === "number" ? (statsSnap!.data()!.total as number) : (Array.isArray(prev) ? prev.length : 0)) + 1;
      tx.set(statsRef, { recent, total, updatedAt: t });
      // Publication toutes les 5 nouvelles notes seulement, moyenne à 0,1 près, nombre arrondi à la dizaine inférieure.
      // Rien n'est écrit sur la fiche tant qu'il y a moins de 10 notes ; publication à la 10e puis toutes les 5 notes.
      if (total >= MIN_RATINGS_PUBLISHED && total % PUBLISH_EVERY === 0) {
        tx.update(driverRef, {
          rating: { average: Math.round(average * 10) / 10, count: Math.floor(recent.length / 10) * 10, windowSize, updatedAt: t },
        });
      }
    }
  });
  const reviewUrl = stars === 5 ? googleReviewUrl() : null;
  return { rated: true, stars, suggestGoogleReview: reviewUrl !== null, googleReviewUrl: reviewUrl };
}
