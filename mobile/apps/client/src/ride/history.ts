// « Mes courses » (M4f) : lecteur STRICT d'une page de `GET /api/client/rides?scope=…`, pagination, libellés et
// actions proposées. Aucun prix, statut ni droit calculé ici : le serveur décide, l'appli affiche. Les actions ne sont
// que des indices d'affichage (le serveur refuse ce qu'il ne permet pas).

import { ClientApiError } from "../api/errors";
import { formatCents } from "../trip/format";
import { formatDay, formatTime, parisWall } from "../trip/when";
import {
  badResponse,
  centsOrNull,
  clipText,
  isRideId,
  isoOrNull,
  parsePaymentState,
  parseRideStatus,
  recOf,
  showsCancel,
  type PaymentState,
  type RideStatus,
} from "./ride";

export type RideScope = "upcoming" | "past";

export interface HistoryRide {
  id: string;
  reservationId: string;
  status: RideStatus;
  depart: string;
  arrivee: string;
  departureAt: string | null;
  totalCents: number | null;
  paymentState: PaymentState;
  cancellationFeeCents: number | null;
  rated: boolean;
}

export interface RidePage {
  rides: HistoryRide[];
  /** Curseur de la page suivante, ou null s'il n'y en a plus. */
  nextCursor: string | null;
}

export const PAGE_SIZE = 20;
const CURSOR_RE = /^\d{1,6}$/;

export const isCursor = (v: unknown): v is string => typeof v === "string" && CURSOR_RE.test(v);

/** Page de courses : un identifiant douteux est ignoré, un statut inconnu rend la page invalide, un curseur douteux met fin à la liste. */
export function parseRidePage(raw: unknown): RidePage {
  const root = recOf(raw);
  const list = root.rides;
  if (!Array.isArray(list)) return badResponse();
  const rides: HistoryRide[] = [];
  for (const item of list) {
    const r = recOf(item);
    const id = typeof r.id === "string" ? r.id : "";
    if (!isRideId(id)) continue;
    rides.push({
      id,
      reservationId: clipText(r.reservationId, 60),
      status: parseRideStatus(r.status),
      depart: clipText(r.depart, 300),
      arrivee: clipText(r.arrivee, 300),
      departureAt: isoOrNull(r.departureAt),
      totalCents: centsOrNull(r.totalCents),
      paymentState: parsePaymentState(r.paymentState),
      cancellationFeeCents: centsOrNull(r.cancellationFeeCents),
      rated: r.rated === true,
    });
  }
  return { rides, nextCursor: isCursor(root.nextCursor) ? root.nextCursor : null };
}

/** Ajoute une page à la liste déjà affichée, sans doublon (une course déjà présente garde sa place). */
export function appendPage(current: readonly HistoryRide[], page: RidePage): HistoryRide[] {
  const seen = new Set(current.map((r) => r.id));
  // Sans doublon, y compris à l'intérieur de la page (clé de liste unique).
  return [...current, ...page.rides.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))];
}

/** Paramètres de requête d'une page (validés avant l'envoi). */
export function pageQuery(scope: RideScope, cursor: string | null, limit = PAGE_SIZE): { scope: RideScope; limit: number; cursor?: string } {
  if (scope !== "upcoming" && scope !== "past") throw new Error("Onglet inconnu.");
  if (cursor !== null && !isCursor(cursor)) throw new Error("Curseur invalide.");
  const bounded = Number.isInteger(limit) && limit >= 1 && limit <= 50 ? limit : PAGE_SIZE;
  return { scope, limit: bounded, ...(cursor !== null ? { cursor } : {}) };
}

// ---------------------------------------------------------------- Libellés

/** « vendredi 18 déc. · 14 h 30 », en heure de Paris ; « Date inconnue » si le serveur n'en fournit pas. */
export function formatRideDate(iso: string | null): string {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "Date inconnue";
  const wall = parisWall(new Date(iso));
  return `${formatDay(wall)} · ${formatTime(wall)}`;
}

const STATUS_LABELS: Record<RideStatus, string> = {
  searching: "Recherche d'un chauffeur",
  accepted: "Chauffeur trouvé",
  driver_en_route: "Chauffeur en route",
  driver_arrived: "Chauffeur arrivé",
  in_progress: "En course",
  completed: "Terminée",
  cancelled: "Annulée",
};

export const statusLabel = (status: RideStatus): string => STATUS_LABELS[status];

/** Montant affiché sur une carte : frais d'annulation s'il y en a, sinon le prix annoncé par le serveur. */
export function rideAmountLabel(ride: Pick<HistoryRide, "status" | "totalCents" | "cancellationFeeCents">): string | null {
  if (ride.status === "cancelled") return ride.cancellationFeeCents && ride.cancellationFeeCents > 0 ? `Frais ${formatCents(ride.cancellationFeeCents)}` : null;
  return ride.totalCents === null ? null : formatCents(ride.totalCents);
}

/** Phrase courte sur le paiement ; null quand rien d'utile n'est à dire. */
export function paymentLabel(state: PaymentState | undefined, status: RideStatus): string | null {
  switch (state) {
    case "paid":
      return "Payée";
    case "authorized":
      return status === "completed" ? "Paiement en cours de traitement" : "Empreinte bancaire posée, rien n'est débité avant la fin de la course";
    case "card_saved":
      return "Carte enregistrée, l'empreinte sera posée avant la course";
    case "released":
      return "Aucune somme débitée";
    case "failed":
      return "Paiement refusé";
    case "action_required":
      return "Confirmation bancaire requise";
    default:
      return null;
  }
}

// ---------------------------------------------------------------- Actions (indices d'affichage)

/** « Noter » : course terminée pas encore notée. Le serveur refuse une seconde note (409 `already_rated`). */
export const canRate = (r: { status: RideStatus; rated?: boolean; rating?: number | null }): boolean =>
  r.status === "completed" && r.rated !== true && (r.rating === undefined || r.rating === null);

/** « Reçu » : course terminée payée, ou annulée avec des frais débités. Le serveur est juge (409 `receipt_unavailable`). */
export function canReceipt(r: { status: RideStatus; paymentState?: PaymentState; cancellationFeeCents?: number | null; cancellation?: { feeCents: number; paymentOutcome: string | null } | null }): boolean {
  if (r.status === "completed") return r.paymentState === "paid";
  if (r.status === "cancelled") {
    const fee = r.cancellation?.feeCents ?? r.cancellationFeeCents ?? 0;
    const outcome = r.cancellation ? r.cancellation.paymentOutcome === "captured" : r.paymentState === "paid";
    return fee > 0 && outcome;
  }
  return false;
}

/** « Recommander » : course passée avec ses deux points ; le serveur relit les adresses et refuse sinon (404). */
export const canRecommend = (status: RideStatus): boolean => status === "completed" || status === "cancelled";

/** « Annuler » : course à venir annulable (le serveur reste juge : frais, démarrée). */
export const canCancelUpcoming = (status: RideStatus): boolean => showsCancel(status);

/** Message d'une erreur de lecture d'une course introuvable ou inattendue. */
export const isNotFound = (e: unknown): boolean => e instanceof ClientApiError && e.status === 404;
