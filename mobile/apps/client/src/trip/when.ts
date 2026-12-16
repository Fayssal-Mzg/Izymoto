// Choix « Maintenant / Plus tard » (M4c). Le serveur reste juge (docs/api/client-v1.md §4) : ces bornes évitent
// seulement d'envoyer une date que le serveur refuserait (`date_too_soon` : moins de 15 min ; `date_too_far` :
// plus d'un an ; `date_in_past`). L'heure est celle de PARIS (heure murale, sans fuseau), comme attendu par
// `when.at`. Une « heure murale » est représentée par un Date « UTC fictif » : getUTC* donne l'heure de Paris.

export const MIN_LEAD_MINUTES = 15;
export const MAX_AHEAD_DAYS = 365;
export const MINUTE_STEP = 5;
const MIN = 60_000;
const DAY = 86_400_000;

/** Heure murale de Paris à l'instant donné (UTC fictif, à la minute). Repli : heure locale de l'appareil. */
export function parisWall(now: Date): Date {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Paris",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
    if (Number.isFinite(wall)) return new Date(wall);
  } catch {
    // Intl indisponible : repli ci-dessous.
  }
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes()));
}

const roundUpToStep = (wall: Date): Date => {
  const ms = Math.ceil(wall.getTime() / (MINUTE_STEP * MIN)) * MINUTE_STEP * MIN;
  return new Date(ms);
};

// Marge d'une minute au-dessus des 15 min exigées : le serveur compare avec son horloge, après le trajet réseau.
const LEAD_MARGIN_MINUTES = 1;

// Dernier dimanche d'un mois (jour du mois) : changements d'heure de Paris (mars : 02:00 -> 03:00 ; octobre : 03:00 -> 02:00).
function lastSunday(year: number, monthIndex: number): number {
  const last = new Date(Date.UTC(year, monthIndex + 1, 0));
  return last.getUTCDate() - last.getUTCDay();
}

const isSpringGap = (wall: Date) => wall.getUTCMonth() === 2 && wall.getUTCDate() === lastSunday(wall.getUTCFullYear(), 2) && wall.getUTCHours() === 2;
const isAutumnOverlap = (wall: Date) => wall.getUTCMonth() === 9 && wall.getUTCDate() === lastSunday(wall.getUTCFullYear(), 9) && wall.getUTCHours() === 2;

/**
 * Heure inexistante (nuit du passage à l'heure d'été, 02:xx) : avant -> 01:55 ; sinon -> 03:00.
 * Toute autre heure est rendue telle quelle.
 */
export function skipSpringGap(wall: Date, direction: "forward" | "backward" = "forward"): Date {
  if (!isSpringGap(wall)) return wall;
  const day = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate());
  return new Date(direction === "forward" ? day + 3 * 60 * MIN : day + 60 * MIN + 55 * MIN);
}

export function laterBounds(now: Date): { min: Date; max: Date } {
  // Les secondes écoulées comptent : à 10:00:59, 15 min plus tard = 10:15:59, pas 10:15:00.
  const wall = new Date(parisWall(now).getTime() + now.getUTCSeconds() * 1000);
  return {
    min: skipSpringGap(roundUpToStep(new Date(wall.getTime() + (MIN_LEAD_MINUTES + LEAD_MARGIN_MINUTES) * MIN))),
    max: new Date(wall.getTime() + MAX_AHEAD_DAYS * DAY),
  };
}

/** Valeur proposée à l'ouverture de « Plus tard » : dans une heure, arrondie. */
export function defaultLater(now: Date): Date {
  return clampLater(roundUpToStep(new Date(parisWall(now).getTime() + 60 * MIN)), now);
}

export function clampLater(wall: Date, now: Date, direction: "forward" | "backward" = "forward"): Date {
  const { min, max } = laterBounds(now);
  if (wall.getTime() < min.getTime()) return min;
  if (wall.getTime() > max.getTime()) return max;
  const fixed = skipSpringGap(wall, direction);
  return fixed.getTime() < min.getTime() ? min : fixed;
}

/** Message d'erreur si l'heure choisie est hors bornes, sinon null. */
export function validateLater(wall: Date, now: Date): string | null {
  const { min, max } = laterBounds(now);
  if (wall.getTime() < min.getTime()) return `Choisissez un départ dans au moins ${MIN_LEAD_MINUTES} minutes, ou « Maintenant ».`;
  if (wall.getTime() > max.getTime()) return "Choisissez une date dans l'année qui vient.";
  return null;
}

/** Ajoute des minutes (positives ou négatives) en restant dans les bornes. */
export function stepWall(wall: Date, deltaMinutes: number, now: Date): Date {
  return clampLater(new Date(wall.getTime() + deltaMinutes * MIN), now, deltaMinutes < 0 ? "backward" : "forward");
}

/** Change le jour en gardant l'heure ; borné. */
export function withDay(wall: Date, day: Date, now: Date): Date {
  const next = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), wall.getUTCHours(), wall.getUTCMinutes()));
  return clampLater(next, now);
}

/** Jours proposés (à partir du premier jour possible). */
export function dayOptions(now: Date, count = 14): Date[] {
  const { min } = laterBounds(now);
  const first = Date.UTC(min.getUTCFullYear(), min.getUTCMonth(), min.getUTCDate());
  return Array.from({ length: count }, (_, i) => new Date(first + i * DAY));
}

/** Corps `when` du devis. Heure murale de Paris « AAAA-MM-JJTHH:mm » sans fuseau (contrat §4). */
export function whenPayload(mode: "now" | "later", wall: Date | null): { mode: "now" } | { mode: "later"; at: string } {
  if (mode === "now" || !wall) return { mode: "now" };
  const at = wall.toISOString().slice(0, 16);
  // Heure qui se répète en octobre (02:xx deux fois) : première occurrence, heure d'été (+02:00), explicitement.
  return { mode: "later", at: isAutumnOverlap(wall) ? `${at}:00+02:00` : at };
}

const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

export function formatDay(wall: Date): string {
  return `${DAYS[wall.getUTCDay()]} ${wall.getUTCDate()} ${MONTHS[wall.getUTCMonth()]}`;
}

export function formatTime(wall: Date): string {
  return `${String(wall.getUTCHours()).padStart(2, "0")} h ${String(wall.getUTCMinutes()).padStart(2, "0")}`;
}
