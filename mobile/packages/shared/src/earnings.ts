// Gains estimés du chauffeur (lot M3e). Fonctions pures, sans accès au réseau.
// Le serveur reste la source de vérité : la part de chaque course est `driverShareCents`, écrite à
// l'acceptation (`lib/rides/actions.ts`). L'appli ne la recalcule JAMAIS (aucun repli « prix × 0,8 »)
// et n'invente aucune règle financière : elle additionne, par période, ce que le serveur a figé.

import type { HistoryRide } from "./rides";

// Statuts comptés, comme le tableau de bord du site (`app/chauffeur/page.tsx`).
export const EARNING_STATUSES: readonly string[] = ["completed_by_driver", "completed"];
// Paiement échoué ou libéré : course hors total, listée à part (choix provisoire, question Q2 du lot).
export const EXCLUDED_PAYMENT: readonly string[] = ["failed", "released"];

// Taux affiché dans la mention (affichage seulement ; testé contre `COMMISSION_RATE` du serveur).
export const DISPLAY_COMMISSION_PERCENT = 20;

export const EARNINGS_DISCLAIMER = `Montants estimés à partir de vos courses terminées, après commission Izymoto de ${DISPLAY_COMMISSION_PERCENT} %. Le montant effectivement versé fait foi.`;

export type PeriodKind = "week" | "month";

export interface PeriodBounds {
  start: Date; // inclus
  end: Date; // exclu
  label: string;
}

const MONTHS_SHORT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const MONTHS_LONG = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];

// Période en heure locale du téléphone (choix provisoire, question Q6). `offset` : 0 = période en cours,
// -1 = précédente… ; jamais positif (pas de navigation vers le futur).
export function periodBounds(kind: PeriodKind, offset: number, now: Date): PeriodBounds {
  if (!Number.isInteger(offset) || offset > 0) throw new RangeError("offset doit être un entier négatif ou nul");
  if (kind !== "week" && kind !== "month") throw new RangeError("période inconnue");
  if (Number.isNaN(now.getTime())) throw new RangeError("date invalide");
  const y = now.getFullYear();
  const m = now.getMonth();
  if (kind === "month") {
    const start = new Date(y, m + offset, 1);
    const end = new Date(y, m + offset + 1, 1);
    return { start, end, label: `${MONTHS_LONG[start.getMonth()]} ${start.getFullYear()}` };
  }
  // Lundi → dimanche. `new Date(y, m, d + n)` suit le calendrier local : sûr aux changements d'heure.
  const sinceMonday = (now.getDay() + 6) % 7;
  const start = new Date(y, m, now.getDate() - sinceMonday + offset * 7);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  const last = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  const a = `${start.getDate()}`;
  const b = `${last.getDate()}`;
  let label: string;
  if (start.getFullYear() !== last.getFullYear()) {
    label = `Semaine du ${a} ${MONTHS_SHORT[start.getMonth()]} ${start.getFullYear()} au ${b} ${MONTHS_SHORT[last.getMonth()]} ${last.getFullYear()}`;
  } else if (start.getMonth() !== last.getMonth()) {
    label = `Semaine du ${a} ${MONTHS_SHORT[start.getMonth()]} au ${b} ${MONTHS_SHORT[last.getMonth()]} ${last.getFullYear()}`;
  } else {
    label = `Semaine du ${a} au ${b} ${MONTHS_SHORT[last.getMonth()]} ${last.getFullYear()}`;
  }
  return { start, end, label };
}

// Date de rattachement à une période : date de la course, sinon date de création, sinon aucune
// (course hors de toute période). Choix provisoire, question Q6.
export function rideEarningDate(ride: Pick<HistoryRide, "reservationDate" | "createdAt">): Date | null {
  return ride.reservationDate ?? ride.createdAt ?? null;
}

// Liste BLANCHE des paiements (choix prudent provisoire, question Q2) : valeurs réellement écrites par le
// serveur dans `bookings.paymentStatus`. Toute autre valeur (absente, inconnue, autre casse) = à vérifier, hors total.
export const COLLECTED_PAYMENT: readonly string[] = ["captured", "paid_wallet"];
export const PENDING_PAYMENT: readonly string[] = ["authorized", "card_saved", "hold_in_progress", "action_required", "captured", "paid_wallet"];

export type EarningState = "collected" | "pending" | "notCounted" | "paymentUnknown" | "unknownAmount";

export interface EarningLine {
  ride: HistoryRide;
  date: Date;
  state: EarningState;
}

export interface Earnings {
  totalCents: number;
  collectedCents: number;
  pendingCents: number;
  countedRides: number;
  // Toutes les courses terminées de la période (comptées ou non), plus récentes d'abord.
  counted: EarningLine[];
}

export const EARNING_STATE_LABELS: Record<EarningState, string> = {
  collected: "Encaissée",
  pending: "En attente d'encaissement",
  notCounted: "Paiement non abouti — non comptée",
  paymentUnknown: "Statut de paiement à vérifier — non comptée",
  unknownAmount: "Montant indisponible",
};

// Part plausible : entier de centimes, de 0 à 1 milliard (10 M€) ; au-delà, illisible.
const MAX_SHARE_CENTS = 1e9;
const isCents = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= MAX_SHARE_CENTS;

export function earningsFor(rides: readonly HistoryRide[], bounds: PeriodBounds): Earnings {
  const startMs = bounds.start.getTime();
  const endMs = bounds.end.getTime();
  const counted: EarningLine[] = [];
  let collectedCents = 0;
  let pendingCents = 0;
  let countedRides = 0;
  for (const ride of rides) {
    if (!EARNING_STATUSES.includes(ride.status)) continue;
    const date = rideEarningDate(ride);
    if (!date) continue;
    const t = date.getTime();
    if (!(t >= startMs && t < endMs)) continue;
    let state: EarningState;
    const pay = ride.paymentStatus;
    const done = ride.status === "completed";
    if (pay !== null && EXCLUDED_PAYMENT.includes(pay)) state = "notCounted";
    else if (pay === null || !(done ? COLLECTED_PAYMENT : PENDING_PAYMENT).includes(pay)) state = "paymentUnknown";
    else if (!isCents(ride.driverShareCents)) state = "unknownAmount";
    else state = done ? "collected" : "pending";
    if (state === "collected" && isCents(ride.driverShareCents)) {
      collectedCents += ride.driverShareCents;
      countedRides += 1;
    } else if (state === "pending" && isCents(ride.driverShareCents)) {
      pendingCents += ride.driverShareCents;
      countedRides += 1;
    }
    counted.push({ ride, date, state });
  }
  counted.sort((a, b) => b.date.getTime() - a.date.getTime());
  return { totalCents: collectedCents + pendingCents, collectedCents, pendingCents, countedRides, counted };
}

// Montant lu en toutes lettres (lecteurs d'écran) : « 412 euros et 80 centimes ».
export function spokenEuros(cents: number | null): string {
  if (!isCents(cents)) return "montant indisponible";
  const euros = Math.floor(cents / 100);
  const rest = cents % 100;
  const e = `${euros} euro${euros > 1 ? "s" : ""}`;
  return rest === 0 ? e : `${e} et ${rest} centime${rest > 1 ? "s" : ""}`;
}

// --- IBAN ------------------------------------------------------------------------------------

// IBAN masqué : 4 premiers + 4 derniers caractères (« FR76 •••• 0189 »), ou seulement les 4 derniers
// (« •••• 0189 ») sous 20 caractères. Valeur illisible, trop courte (< 15) ou trop longue (> 34) → null.
export function maskIban(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 200) return null;
  const raw = value.replace(/\s+/g, "");
  if (raw.length < 15 || raw.length > 34 || !/^[A-Za-z0-9]+$/.test(raw)) return null;
  const clean = raw.toUpperCase();
  return clean.length < 20 ? `•••• ${clean.slice(-4)}` : `${clean.slice(0, 4)} •••• ${clean.slice(-4)}`;
}

// Compte de versement tel que l'écran le reçoit : l'IBAN complet n'en sort jamais.
export interface PayoutAccount {
  ibanMasked: string | null;
}

// `data` = document `drivers/{uid}` (lecture seule). Seule la forme masquée est renvoyée.
export function hydratePayoutAccount(data: unknown): PayoutAccount {
  const bank = typeof data === "object" && data !== null ? (data as { bank?: unknown }).bank : undefined;
  const iban = typeof bank === "object" && bank !== null ? (bank as { iban?: unknown }).iban : undefined;
  return { ibanMasked: maskIban(iban) };
}

