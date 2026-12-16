import { Timestamp } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";

// Configuration serveur de l'appli Client (D-028) : `settings/pricing`, lue par le serveur
// (Admin SDK), écrite uniquement par `PUT /api/admin/settings/pricing` (admin, journalisé).
// Valeurs par défaut dans le code si le document est absent ou illisible, champ par champ.
// Le supplément priorité du SITE reste celui de `lib/pricing` (20 €) : choix provisoire.

export interface PricingConfig {
  priority: { enabled: boolean; amountCents: number };
  /** Distance routière (km) à partir de laquelle un trajet hors forfait passe en devis. */
  longDistanceKm: number;
  cancellation: {
    immediateFreeMinutes: number;
    immediateFeeCents: number;
    scheduledFreeHoursBefore: number;
    scheduledFeePercent: number;
    noShowWaitMinutes: number;
    noShowFeePercent: number;
    noShowMinFeeCents: number;
  };
  /** Part du chauffeur sur les frais d'annulation / client absent (0 à 1). */
  driverFeeShareRate: number;
  ratings: { windowSize: number };
  /** Plafond global journalier d'appels Google Maps (autocomplétion, détails, géocodage inverse, itinéraires). */
  maps: { dailyCap: number; perUserDailyCap: number };
}

export const DEFAULT_PRICING_CONFIG: PricingConfig = {
  priority: { enabled: true, amountCents: 2000 },
  longDistanceKm: 80,
  cancellation: {
    immediateFreeMinutes: 5,
    immediateFeeCents: 1000,
    scheduledFreeHoursBefore: 1,
    scheduledFeePercent: 50,
    noShowWaitMinutes: 10,
    noShowFeePercent: 50,
    noShowMinFeeCents: 1000,
  },
  driverFeeShareRate: 0.8,
  ratings: { windowSize: 50 },
  maps: { dailyCap: 3000, perUserDailyCap: 300 },
};

export const QUOTE_TTL_SECONDS = 600;
export const SAVED_PLACES_MAX = 20;

// Lien d'avis Google (variable GOOGLE_REVIEW_URL) : https seulement, sans identifiants ni fragment, 300 caractères
// au plus ; absent ou invalide -> null (l'appli n'invite pas à laisser un avis).
// Seuls les hôtes de liens d'avis Google sont acceptés (même liste dans l'appli).
const REVIEW_HOSTS = new Set(["g.page", "search.google.com", "maps.app.goo.gl"]);

export function googleReviewUrl(raw: string | undefined = process.env.GOOGLE_REVIEW_URL): string | null {
  const value = (raw ?? "").trim();
  if (!value || value.length > 300 || /\s/.test(value)) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== "https:" || u.username || u.password || u.hash || u.port || !REVIEW_HOSTS.has(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

type Bound = { min: number; max: number; int?: boolean };
const BOUNDS = {
  "priority.amountCents": { min: 0, max: 20_000, int: true },
  longDistanceKm: { min: 10, max: 250 },
  "cancellation.immediateFreeMinutes": { min: 0, max: 120, int: true },
  "cancellation.immediateFeeCents": { min: 0, max: 20_000, int: true },
  "cancellation.scheduledFreeHoursBefore": { min: 0, max: 168 },
  "cancellation.scheduledFeePercent": { min: 0, max: 100 },
  "cancellation.noShowWaitMinutes": { min: 0, max: 120, int: true },
  "cancellation.noShowFeePercent": { min: 0, max: 100 },
  "cancellation.noShowMinFeeCents": { min: 0, max: 20_000, int: true },
  driverFeeShareRate: { min: 0, max: 1 },
  "ratings.windowSize": { min: 20, max: 500, int: true },
  "maps.dailyCap": { min: 0, max: 1_000_000, int: true },
  "maps.perUserDailyCap": { min: 0, max: 100_000, int: true },
} satisfies Record<string, Bound>;

type BoundKey = keyof typeof BOUNDS;

const num = (v: unknown, b: Bound): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= b.min && v <= b.max && (!b.int || Number.isInteger(v)) ? v : null;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// Fusionne un document (éventuellement incomplet ou corrompu) avec les valeurs par défaut.
export function sanitizePricingConfig(raw: unknown): PricingConfig {
  const d = DEFAULT_PRICING_CONFIG;
  const r = obj(raw);
  const p = obj(r.priority);
  const c = obj(r.cancellation);
  const rt = obj(r.ratings);
  const mp = obj(r.maps);
  const pick = (v: unknown, key: BoundKey, fallback: number) => num(v, BOUNDS[key]) ?? fallback;
  return {
    priority: {
      enabled: typeof p.enabled === "boolean" ? p.enabled : d.priority.enabled,
      amountCents: pick(p.amountCents, "priority.amountCents", d.priority.amountCents),
    },
    longDistanceKm: pick(r.longDistanceKm, "longDistanceKm", d.longDistanceKm),
    cancellation: {
      immediateFreeMinutes: pick(c.immediateFreeMinutes, "cancellation.immediateFreeMinutes", d.cancellation.immediateFreeMinutes),
      immediateFeeCents: pick(c.immediateFeeCents, "cancellation.immediateFeeCents", d.cancellation.immediateFeeCents),
      scheduledFreeHoursBefore: pick(c.scheduledFreeHoursBefore, "cancellation.scheduledFreeHoursBefore", d.cancellation.scheduledFreeHoursBefore),
      scheduledFeePercent: pick(c.scheduledFeePercent, "cancellation.scheduledFeePercent", d.cancellation.scheduledFeePercent),
      noShowWaitMinutes: pick(c.noShowWaitMinutes, "cancellation.noShowWaitMinutes", d.cancellation.noShowWaitMinutes),
      noShowFeePercent: pick(c.noShowFeePercent, "cancellation.noShowFeePercent", d.cancellation.noShowFeePercent),
      noShowMinFeeCents: pick(c.noShowMinFeeCents, "cancellation.noShowMinFeeCents", d.cancellation.noShowMinFeeCents),
    },
    driverFeeShareRate: pick(r.driverFeeShareRate, "driverFeeShareRate", d.driverFeeShareRate),
    ratings: { windowSize: pick(rt.windowSize, "ratings.windowSize", d.ratings.windowSize) },
    maps: {
      dailyCap: pick(mp.dailyCap, "maps.dailyCap", d.maps.dailyCap),
      perUserDailyCap: pick(mp.perUserDailyCap, "maps.perUserDailyCap", d.maps.perUserDailyCap),
    },
  };
}

// Validation stricte d'une modification admin : toute clé inconnue ou valeur hors bornes est refusée.
export function validatePricingPatch(body: unknown): { ok: true; patch: Record<string, unknown> } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Corps invalide." };
  const src = body as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  const groups: Record<string, string[]> = {
    priority: ["enabled", "amountCents"],
    cancellation: [
      "immediateFreeMinutes", "immediateFeeCents", "scheduledFreeHoursBefore", "scheduledFeePercent",
      "noShowWaitMinutes", "noShowFeePercent", "noShowMinFeeCents",
    ],
    ratings: ["windowSize"],
    maps: ["dailyCap", "perUserDailyCap"],
  };
  const top = ["longDistanceKm", "driverFeeShareRate"];
  const has = (o: object, k: string) => Object.hasOwn(o, k);
  for (const [k, v] of Object.entries(src)) {
    if (top.includes(k) && has(BOUNDS, k)) {
      if (num(v, BOUNDS[k as BoundKey]) === null) return { ok: false, error: `Valeur invalide : ${k}.` };
      patch[k] = v;
    } else if (has(groups, k)) {
      const g = obj(v);
      if (v === null || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: `Valeur invalide : ${k}.` };
      const out: Record<string, unknown> = {};
      for (const [gk, gv] of Object.entries(g)) {
        if (!groups[k].includes(gk) || !has(BOUNDS, `${k}.${gk}`) && !(k === "priority" && gk === "enabled")) return { ok: false, error: `Clé inconnue : ${k}.${gk}.` };
        if (k === "priority" && gk === "enabled") {
          if (typeof gv !== "boolean") return { ok: false, error: "Valeur invalide : priority.enabled." };
          out[gk] = gv;
        } else {
          if (num(gv, BOUNDS[`${k}.${gk}` as BoundKey]) === null) return { ok: false, error: `Valeur invalide : ${k}.${gk}.` };
          out[gk] = gv;
        }
      }
      patch[k] = out;
    } else {
      return { ok: false, error: `Clé inconnue : ${k}.` };
    }
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: "Aucune valeur à modifier." };
  return { ok: true, patch };
}

const CACHE_MS = 60_000;
let cache: { at: number; value: PricingConfig } | null = null;

export async function getPricingConfig(nowMs: number = Date.now()): Promise<PricingConfig> {
  if (cache && nowMs - cache.at < CACHE_MS) return cache.value;
  let value: PricingConfig;
  try {
    const snap = await getAdminFirestore().collection("settings").doc("pricing").get();
    value = sanitizePricingConfig(snap.data());
  } catch (err) {
    console.error("[pricingConfig] lecture impossible, valeurs par défaut :", err);
    return DEFAULT_PRICING_CONFIG;
  }
  cache = { at: nowMs, value };
  return value;
}

export function resetPricingConfigCache(): void {
  cache = null;
}

// Écriture admin (route /api/admin/settings/pricing) : fusion par groupe, journal d'audit.
export async function updatePricingConfig(adminUid: string, patch: Record<string, unknown>): Promise<PricingConfig> {
  const db = getAdminFirestore();
  const ref = db.collection("settings").doc("pricing");
  const next = await db.runTransaction(async (tx) => {
    const current = obj((await tx.get(ref)).data());
    const merged: Record<string, unknown> = { ...current };
    for (const [k, v] of Object.entries(patch)) {
      merged[k] = v && typeof v === "object" ? { ...obj(current[k]), ...(v as object) } : v;
    }
    const now = Timestamp.now();
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const k of Object.keys(patch)) {
      before[k] = current[k] ?? null;
      after[k] = merged[k];
    }
    tx.set(ref, { ...merged, updatedAt: now, updatedBy: adminUid });
    tx.set(db.collection("auditLogs").doc(), {
      actorUid: adminUid,
      actorRole: "admin",
      action: "settings.pricing",
      details: { keys: Object.keys(patch), before, after },
      at: now,
    });
    return sanitizePricingConfig(merged);
  });
  resetPricingConfigCache();
  return next;
}

// Partie publique renvoyée à l'appli (sans la part chauffeur).
export function publicConfig(c: PricingConfig) {
  return {
    priority: c.priority,
    longDistanceKm: c.longDistanceKm,
    quoteTtlSeconds: QUOTE_TTL_SECONDS,
    cancellation: c.cancellation,
    ratings: c.ratings,
    savedPlacesMax: SAVED_PLACES_MAX,
    googleReviewUrl: googleReviewUrl(),
  };
}
