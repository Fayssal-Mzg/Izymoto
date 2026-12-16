// Note d'une course (M4f, D-036) : 1 à 5 étoiles, commentaire facultatif (500 caractères au plus), une seule note par
// course. Machine d'états pure de l'écran, lecteur strict de la réponse, invitation à un avis Google (5 étoiles
// seulement, lien https fourni par le serveur). Aucune moyenne ni règle de publication ici : c'est le serveur.

import { ClientApiError, describeApiError } from "../api/errors";
import { cleanText, clipText } from "../text";

export const MAX_COMMENT = 500;

/** Lien d'avis : https vers un hôte Google d'avis (mêmes hôtes que le serveur), sans port, identifiants ni fragment, 300 caractères au plus. */
export function safeReviewUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > 300 || /\s/.test(v)) return null;
  if (!/^https:\/\/(g\.page|search\.google\.com|maps\.app\.goo\.gl)(\/[^\s#@]*)?$/.test(v)) return null;
  return v;
}

export interface RatingResult {
  stars: number;
  suggestGoogleReview: boolean;
  googleReviewUrl: string | null;
}

export function parseRatingResult(raw: unknown): RatingResult {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!o || o.rated !== true || typeof o.stars !== "number" || !Number.isInteger(o.stars) || o.stars < 1 || o.stars > 5) {
    throw new ClientApiError(0, "invalid_response", "Réponse inattendue.");
  }
  return { stars: o.stars, suggestGoogleReview: o.suggestGoogleReview === true, googleReviewUrl: safeReviewUrl(o.googleReviewUrl) };
}

/** Lien d'avis de la configuration (`GET /api/client/config`) ; null si absent ou douteux. */
export const parseConfigReviewUrl = (raw: unknown): string | null =>
  raw && typeof raw === "object" && !Array.isArray(raw) ? safeReviewUrl((raw as Record<string, unknown>).googleReviewUrl) : null;

/** Invitation à laisser un avis : 5 étoiles données ET 5 étoiles confirmées par le serveur ET lien valide. Jamais en dessous. */
export function reviewInvitation(sent: number, result: RatingResult, configUrl: string | null = null): string | null {
  if (sent !== 5 || result.stars !== 5 || !result.suggestGoogleReview) return null;
  return safeReviewUrl(result.googleReviewUrl ?? configUrl);
}

/** Corps de la requête de note : le commentaire est rogné, borné, et omis s'il est vide. */
export function ratingBody(stars: number, comment: string): { stars: number; comment?: string } {
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new Error("Note invalide.");
  const text = clipText(cleanText(comment), MAX_COMMENT).trim();
  return text ? { stars, comment: text } : { stars };
}

export type RatingState =
  | { step: "idle"; stars: number; comment: string; message: string | null }
  | { step: "submitting"; stars: number; comment: string }
  | { step: "done"; stars: number; reviewUrl: string | null; already: boolean }
  | { step: "skipped" };

export type RatingAction =
  | { type: "pick"; stars: number }
  | { type: "comment"; text: string }
  | { type: "submit" }
  | { type: "success"; result: RatingResult; configUrl?: string | null }
  | { type: "failure"; error: unknown }
  | { type: "skip" };

export const RATING_IDLE: RatingState = { step: "idle", stars: 0, comment: "", message: null };

export function ratingReducer(state: RatingState, action: RatingAction): RatingState {
  switch (action.type) {
    case "pick":
      return state.step === "idle" && Number.isInteger(action.stars) && action.stars >= 1 && action.stars <= 5 ? { ...state, stars: action.stars, message: null } : state;
    case "comment":
      return state.step === "idle" ? { ...state, comment: clipText(cleanText(action.text), MAX_COMMENT) } : state;
    case "submit":
      // Envoi seulement avec une note choisie, et une seule fois à la fois.
      return state.step === "idle" && state.stars >= 1 ? { step: "submitting", stars: state.stars, comment: state.comment } : state;
    case "success":
      return state.step === "submitting"
        ? { step: "done", stars: state.stars, reviewUrl: reviewInvitation(state.stars, action.result, action.configUrl ?? null), already: false }
        : state;
    case "failure": {
      if (state.step !== "submitting") return state;
      // Déjà notée (autre appareil, double appui) : la note existe, aucune invitation (la note donnée est inconnue).
      if (action.error instanceof ClientApiError && action.error.code === "already_rated") return { step: "done", stars: state.stars, reviewUrl: null, already: true };
      const message =
        action.error instanceof ClientApiError && action.error.code === "not_completed" ? "Vous pourrez noter la course une fois terminée." : describeApiError(action.error);
      return { step: "idle", stars: state.stars, comment: state.comment, message };
    }
    case "skip":
      return state.step === "idle" ? { step: "skipped" } : state;
  }
}

export const starLabel = (n: number): string => `${n} étoile${n > 1 ? "s" : ""}`;
