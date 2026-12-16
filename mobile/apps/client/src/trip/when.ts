// Choix « Maintenant / Plus tard » (M4c). Le serveur reste juge (docs/api/client-v1.md §4) : ces bornes évitent
// seulement d'envoyer une date que le serveur refuserait (`date_too_soon` : moins de 15 min ; `date_too_far` :
// plus d'un an ; `date_in_past`). L'heure est celle de PARIS (heure murale, sans fuseau), comme attendu par
// `when.at`. Une « heure murale » est représentée par un Date « UTC fictif » : getUTC* donne l'heure de Paris.

export const MIN_LEAD_MINUTES = 15;
export const MAX_AHEAD_DAYS = 365;
export const MINUTE_STEP = 5;
const MIN = 60_000;
const DAY = 86_400_000;

/** Heure murale de Paris à l'instant donné (UTC fictif). Repli : heure locale de l'appareil. */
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

export function laterBounds(now: Date): { min: Date; max: Date } {
  const wall = parisWall(now);
  return {
    min: roundUpToStep(new Date(wall.getTime() + MIN_LEAD_MINUTES * MIN)),
    max: new Date(wall.getTime() + MAX_AHEAD_DAYS * DAY),
  };
}

/** Valeur proposée à l'ouverture de « Plus tard » : dans une heure, arrondie. */
export function defaultLater(now: Date): Date {
  return clampLater(roundUpToStep(new Date(parisWall(now).getTime() + 60 * MIN)), now);
}

export function clampLater(wall: Date, now: Date): Date {
  const { min, max } = laterBounds(now);
  if (wall.getTime() < min.getTime()) return min;
  if (wall.getTime() > max.getTime()) return max;
  return wall;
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
  return clampLater(new Date(wall.getTime() + deltaMinutes * MIN), now);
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
  return { mode: "later", at: wall.toISOString().slice(0, 16) };
}

const DAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

export function formatDay(wall: Date): string {
  return `${DAYS[wall.getUTCDay()]} ${wall.getUTCDate()} ${MONTHS[wall.getUTCMonth()]}`;
}

export function formatTime(wall: Date): string {
  return `${String(wall.getUTCHours()).padStart(2, "0")} h ${String(wall.getUTCMinutes()).padStart(2, "0")}`;
}
