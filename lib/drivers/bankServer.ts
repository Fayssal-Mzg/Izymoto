import { Timestamp } from "firebase-admin/firestore";
import {
  AdminAuthError,
  getAdminFirestore,
  requireAuth,
  requireRecentAuth,
  type AdminContext,
} from "@/lib/firebase/admin-server";
import { DriverApiError } from "@/lib/drivers/errors";
import { lastFour, maskIban, normalizeBic, normalizeHolder, validateIban } from "@/lib/drivers/iban";
import { sendBankChangedEmail } from "@/lib/emails/bankChangedEmail";

// Coordonnées bancaires du chauffeur (lot « IBAN journalisé »). Tout changement passe par ici :
// validation, connexion récente, plafond, mise à jour de la fiche ET entrée de journal dans la MÊME
// transaction. L'IBAN complet ne sort jamais d'une réponse chauffeur, d'une entrée de journal,
// d'un e-mail ni d'un console.* ; seul GET admin (journalisé) le renvoie en clair.

const QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_CHANGES_PER_WINDOW = 3;
const MAX_REASON = 500;
export const UID_RE = /^(?!__.*__$)[A-Za-z0-9_-]{1,128}$/;

export interface BankActor {
  uid: string;
  role: "driver" | "admin";
}

export interface BankView {
  ibanMasked: string | null;
  bic: string;
  accountHolder: string;
  updatedAt: string;
}

export interface SetBankResult {
  changed: boolean;
  notified?: boolean;
  bank: BankView;
}

const isRecentAuthError = (e: unknown) => e instanceof AdminAuthError && e.message === "Reconnexion requise";

// Identité du chauffeur : connexion récente si elle l'est, sinon connexion ordinaire (`recent: false`).
// La première saisie n'exige pas de reconnexion ; le service l'exige dès qu'un IBAN existe déjà.
export async function requireDriverMaybeRecent(request: Request): Promise<{ auth: AdminContext; recent: boolean }> {
  try {
    return { auth: await requireRecentAuth(request), recent: true };
  } catch (err) {
    if (!isRecentAuthError(err)) throw err;
    return { auth: await requireAuth(request), recent: false };
  }
}

// Administrateur avec connexion récente (modèle de /api/admin/user/delete).
export async function requireRecentAdmin(request: Request): Promise<AdminContext> {
  const auth = await requireRecentAuth(request);
  if ((await getAdminFirestore().collection("users").doc(auth.uid).get()).data()?.isAdmin !== true) {
    throw new AdminAuthError("Accès admin requis", 403);
  }
  return auth;
}

// Les erreurs de reconnexion portent un code lisible par l'interface.
export function recentLoginToApiError(err: unknown): unknown {
  return isRecentAuthError(err) ? new DriverApiError(401, "RECENT_LOGIN_REQUIRED", "Reconnexion requise") : err;
}

export function assertUid(uid: unknown): string {
  if (typeof uid !== "string" || !UID_RE.test(uid)) throw new DriverApiError(400, "INVALID_UID", "Identifiant chauffeur invalide.");
  return uid;
}

function cleanInput(input: { iban?: unknown; bic?: unknown; accountHolder?: unknown }) {
  const iban = validateIban(input.iban);
  if (!iban.ok) {
    throw new DriverApiError(
      400,
      iban.code,
      iban.code === "IBAN_COUNTRY_NOT_ALLOWED" ? "Seuls les IBAN de la zone SEPA sont acceptés." : "IBAN invalide."
    );
  }
  const bic = normalizeBic(input.bic);
  if (bic === null) throw new DriverApiError(400, "INVALID_BIC", "BIC invalide.");
  const accountHolder = normalizeHolder(input.accountHolder);
  if (accountHolder === null) throw new DriverApiError(400, "INVALID_HOLDER", "Titulaire du compte invalide.");
  return { iban: iban.iban, country: iban.country, bic, accountHolder };
}

function cleanReason(reason: unknown): string {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (r.length === 0 || r.length > MAX_REASON) {
    throw new DriverApiError(400, "INVALID_REASON", `Motif obligatoire (${MAX_REASON} caractères maximum).`);
  }
  return r;
}

const countryOf = (iban: unknown) => (typeof iban === "string" && /^[A-Za-z]{2}/.test(iban) ? iban.slice(0, 2).toUpperCase() : null);
const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function setDriverBank(
  actor: BankActor,
  targetUid: string,
  input: { iban?: unknown; bic?: unknown; accountHolder?: unknown },
  opts: { recent: boolean; reason?: unknown }
): Promise<SetBankResult> {
  const clean = cleanInput(input);
  const reason = actor.role === "admin" ? cleanReason(opts.reason) : undefined;
  const db = getAdminFirestore();
  const driverRef = db.collection("drivers").doc(targetUid);

  // Même IBAN chez un autre chauffeur : signalé dans le journal, sans refus.
  const sameIban = await db.collection("drivers").where("bank.iban", "==", clean.iban).limit(2).get();
  const shared = sameIban.docs.some((d) => d.id !== targetUid);

  const outcome = await db.runTransaction(async (tx) => {
    const driver = (await tx.get(driverRef)).data();
    if (!driver) throw new DriverApiError(404, "NO_DRIVER", "Fiche chauffeur introuvable.");
    const status = driver.status;
    const allowed = actor.role === "admin" ? status !== "deleted" : status === "pending" || status === "active";
    if (!allowed) {
      throw new DriverApiError(403, "BANK_LOCKED", "Modification impossible avec le statut actuel du compte. Contactez Izymoto.");
    }
    const prevIban = str(driver.bank?.iban);
    const prevBic = str(driver.bank?.bic);
    const prevHolder = str(driver.bank?.accountHolder);
    const prevMasked = maskIban(prevIban);
    const prevUpdatedAt = driver.bank?.updatedAt instanceof Timestamp ? driver.bank.updatedAt.toDate().toISOString() : new Date(0).toISOString();

    if (prevIban === clean.iban && prevBic === clean.bic && prevHolder === clean.accountHolder) {
      return { changed: false as const, email: null, prevMasked, updatedAt: prevUpdatedAt, firstName: "" };
    }
    // Première saisie sans reconnexion : réservée aux comptes « pending » sans IBAN. Un champ IBAN existant,
    // de n'importe quel type, compte comme IBAN enregistré.
    const rawIban = driver.bank?.iban;
    const hasIban = rawIban !== undefined && rawIban !== null && rawIban !== "";
    if (!opts.recent && (status !== "pending" || hasIban)) {
      throw new DriverApiError(401, "RECENT_LOGIN_REQUIRED", "Reconnexion requise");
    }

    const now = Date.now();
    const at = Timestamp.fromMillis(now);
    let quota: { windowStart: number; count: number } | undefined;
    if (actor.role === "driver") {
      const q = driver.bankChangeQuota as { windowStart?: number; count?: number } | undefined;
      const inWindow = typeof q?.windowStart === "number" && now - q.windowStart < QUOTA_WINDOW_MS;
      const count = inWindow ? (q?.count ?? 0) : 0;
      if (count >= MAX_CHANGES_PER_WINDOW) {
        throw new DriverApiError(429, "RATE_LIMITED", "Trop de modifications. Réessayez dans 24 heures ou contactez Izymoto.");
      }
      quota = { windowStart: inWindow ? (q!.windowStart as number) : now, count: count + 1 };
    }

    tx.update(driverRef, {
      bank: { iban: clean.iban, bic: clean.bic, accountHolder: clean.accountHolder, updatedAt: at, updatedBy: actor.uid },
      ...(quota ? { bankChangeQuota: quota } : {}),
      updatedAt: at,
    });
    tx.set(db.collection("auditLogs").doc(), {
      action: "driver.bank.update",
      actorUid: actor.uid,
      actorRole: actor.role,
      targetUid,
      details: {
        from: { ibanMasked: prevMasked, country: prevIban ? countryOf(prevIban) : null },
        to: { ibanMasked: maskIban(clean.iban), country: clean.country },
        bicChanged: prevBic !== clean.bic,
        holderChanged: prevHolder !== clean.accountHolder,
        firstEntry: !hasIban,
        ...(reason ? { reason } : {}),
        ...(shared ? { ibanSharedWithOtherDriver: true } : {}),
      },
      at,
    });
    return {
      changed: true as const,
      email: typeof driver.email === "string" ? driver.email : "",
      prevMasked,
      updatedAt: at.toDate().toISOString(),
      firstName: str(driver.firstName),
    };
  });

  const bank: BankView = {
    ibanMasked: maskIban(clean.iban),
    bic: clean.bic,
    accountHolder: clean.accountHolder,
    updatedAt: outcome.updatedAt,
  };
  if (!outcome.changed) return { changed: false, bank };

  // Notification : un échec est journalisé (sans donnée) et ne défait pas le changement.
  let notified = false;
  try {
    if (!outcome.email) throw new Error("adresse absente");
    await sendBankChangedEmail({
      to: outcome.email,
      firstName: outcome.firstName,
      at: new Date(outcome.updatedAt),
      by: actor.role === "admin" ? "admin" : "driver",
      ibanLastFour: lastFour(clean.iban),
      country: clean.country,
    });
    notified = true;
  } catch {
    console.error("[driver/bank] notification par e-mail impossible");
    await db
      .collection("auditLogs")
      .add({ action: "driver.bank.notify_failed", actorUid: actor.uid, actorRole: actor.role, targetUid, details: {}, at: Timestamp.now() })
      .catch(() => undefined);
  }
  return { changed: true, notified, bank };
}

// Lecture en clair par l'admin : journalisée dans la même transaction que la lecture.
export async function readBankAsAdmin(adminUid: string, targetUid: string) {
  const db = getAdminFirestore();
  const driverRef = db.collection("drivers").doc(targetUid);
  return db.runTransaction(async (tx) => {
    const driver = (await tx.get(driverRef)).data();
    if (!driver) throw new DriverApiError(404, "NO_DRIVER", "Fiche chauffeur introuvable.");
    tx.set(db.collection("auditLogs").doc(), {
      action: "admin.bank.read",
      actorUid: adminUid,
      actorRole: "admin",
      targetUid,
      details: {},
      at: Timestamp.now(),
    });
    return { iban: str(driver.bank?.iban), bic: str(driver.bank?.bic), accountHolder: str(driver.bank?.accountHolder) };
  });
}

const HISTORY_ACTIONS = new Set(["driver.bank.update", "admin.bank.read", "driver.bank.notify_failed"]);
const side = (v: unknown) => {
  const s = (v ?? {}) as { ibanMasked?: unknown; country?: unknown };
  return { ibanMasked: typeof s.ibanMasked === "string" ? s.ibanMasked : null, country: typeof s.country === "string" ? s.country : null };
};

// Historique : valeurs masquées seulement. Requête par égalité (pas d'index composite), filtre et tri en mémoire.
export async function bankHistory(targetUid: string) {
  const snap = await getAdminFirestore().collection("auditLogs").where("targetUid", "==", targetUid).get();
  const entries = snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }) as Record<string, unknown> & { id: string })
    .filter((e) => typeof e.action === "string" && HISTORY_ACTIONS.has(e.action))
    .map((e) => {
      const at = e.at instanceof Timestamp ? e.at : Timestamp.fromMillis(0);
      const d = (e.details ?? {}) as Record<string, unknown>;
      return {
        id: e.id,
        action: e.action as string,
        actorUid: typeof e.actorUid === "string" ? e.actorUid : "",
        actorRole: typeof e.actorRole === "string" ? e.actorRole : "",
        at: at.toDate().toISOString(),
        _ms: at.toMillis(),
        details:
          e.action === "driver.bank.update"
            ? {
                from: side(d.from),
                to: side(d.to),
                bicChanged: d.bicChanged === true,
                holderChanged: d.holderChanged === true,
                firstEntry: d.firstEntry === true,
                ...(typeof d.reason === "string" ? { reason: d.reason } : {}),
                ...(d.ibanSharedWithOtherDriver === true ? { ibanSharedWithOtherDriver: true } : {}),
              }
            : {},
      };
    })
    .sort((a, b) => b._ms - a._ms)
    .slice(0, 100)
    .map(({ _ms, ...rest }) => rest);
  return { entries };
}
