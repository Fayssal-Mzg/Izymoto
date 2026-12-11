import { randomUUID } from "node:crypto";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { DriverApiError } from "@/lib/drivers/errors";
import {
  DOC_EXTENSIONS,
  MAX_DOC_BYTES,
  detectDocType,
  isDocContentType,
  isDocKind,
  type DocContentType,
  type DocKind,
} from "@/lib/drivers/documents";

// Documents chauffeur (lot M3a, D-021). Le navigateur ou l'appli ne touche jamais Storage
// directement (storage.rules) : dépôt par URL signée vers un dossier temporaire, puis
// finalisation serveur (contenu réel, verrou, journal), lecture par URL signée courte.
// Limite Vercel de 4,5 Mo : aucun fichier ne transite par une route.

const SIGNED_URL_TTL_MS = 5 * 60 * 1000;
const UPLOAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_UPLOAD_URLS_PER_HOUR = 20;
const QUOTA_WINDOW_MS = 60 * 60 * 1000;
const LOCKED_MESSAGE = "Contactez Izymoto pour remplacer un document validé.";

function bucket() {
  const name = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
  if (!name) throw new DriverApiError(500, "STORAGE_NOT_CONFIGURED", "Stockage non configuré.");
  getAdminFirestore(); // initialise l'application Admin
  return getStorage().bucket(name);
}

// Horodatage strictement croissant dans le processus : deux dépôts n'obtiennent jamais le même nom.
// Entre instances, ifGenerationMatch: 0 à l'écriture interdit l'écrasement (décalage et nouvel essai).
let lastStamp = 0;
const nextStamp = () => (lastStamp = Math.max(Date.now(), lastStamp + 1));

const tempPath = (uid: string, uploadId: string) => `driverUploads/${uid}/${uploadId}`;

function cleanKind(kind: unknown): DocKind {
  if (!isDocKind(kind)) throw new DriverApiError(400, "INVALID_KIND", "Type de document inconnu.");
  return kind;
}

// Fiche en attente ou validée ; un chauffeur validé ne remplace pas un document existant.
function assertCanDeposit(driver: FirebaseFirestore.DocumentData | undefined, kind: DocKind) {
  if (!driver) throw new DriverApiError(404, "NO_DRIVER", "Fiche chauffeur introuvable.");
  if (driver.status !== "pending" && driver.status !== "active") {
    throw new DriverApiError(403, "DRIVER_NOT_ALLOWED", "Dépôt de document impossible avec le statut actuel de votre compte.");
  }
  if (driver.status === "active" && typeof driver.documents?.[kind]?.path === "string") {
    throw new DriverApiError(409, "DOC_LOCKED", LOCKED_MESSAGE);
  }
}

export async function createUploadUrl(
  uid: string,
  input: { kind?: unknown; contentType?: unknown; size?: unknown }
) {
  const kind = cleanKind(input.kind);
  if (!isDocContentType(input.contentType)) {
    throw new DriverApiError(400, "INVALID_CONTENT_TYPE", "Format non accepté (JPG, PNG, HEIC ou PDF).");
  }
  const size = input.size;
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > MAX_DOC_BYTES) {
    throw new DriverApiError(400, "INVALID_SIZE", "Fichier vide ou trop volumineux (10 Mo maximum).");
  }
  const db = getAdminFirestore();
  const driverRef = db.collection("drivers").doc(uid);
  // Plafond d'URL délivrées par heure et par chauffeur (abus de coût Storage), compté côté serveur.
  await db.runTransaction(async (tx) => {
    const driver = (await tx.get(driverRef)).data();
    assertCanDeposit(driver, kind);
    const now = Date.now();
    const quota = driver?.uploadUrlQuota as { windowStart?: number; count?: number } | undefined;
    const windowStart = typeof quota?.windowStart === "number" && now - quota.windowStart < QUOTA_WINDOW_MS ? quota.windowStart : null;
    const count = windowStart !== null ? (quota?.count ?? 0) : 0;
    if (count >= MAX_UPLOAD_URLS_PER_HOUR) {
      throw new DriverApiError(429, "RATE_LIMITED", "Trop de dépôts demandés. Réessayez dans une heure.");
    }
    tx.update(driverRef, { uploadUrlQuota: { windowStart: windowStart ?? now, count: count + 1 } });
  });

  const uploadId = randomUUID();
  const expires = Date.now() + SIGNED_URL_TTL_MS;
  const headers = { "Content-Type": input.contentType, "x-goog-content-length-range": `1,${MAX_DOC_BYTES}` };
  const [url] = await bucket()
    .file(tempPath(uid, uploadId))
    .getSignedUrl({
      version: "v4",
      action: "write",
      expires,
      contentType: input.contentType,
      extensionHeaders: { "x-goog-content-length-range": headers["x-goog-content-length-range"] },
    });
  return { uploadId, url, method: "PUT" as const, headers, expiresAt: new Date(expires).toISOString() };
}

const safeFilename = (v: unknown, fallback: string) => {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(-200) : "";
  return s || fallback;
};

export async function finalizeUpload(
  uid: string,
  input: { uploadId?: unknown; kind?: unknown; filename?: unknown }
) {
  const kind = cleanKind(input.kind);
  if (typeof input.uploadId !== "string" || !UPLOAD_ID_RE.test(input.uploadId)) {
    throw new DriverApiError(400, "INVALID_UPLOAD", "Dépôt invalide.");
  }
  const uploadId = input.uploadId;
  const b = bucket();
  // Le chemin est construit avec l'uid du jeton : l'identifiant d'un autre compte ne mène nulle part.
  const tmp = b.file(tempPath(uid, uploadId));
  let created: ReturnType<typeof b.file> | null = null; // copie créée par CET appel : seule à pouvoir être supprimée ici
  try {
    if (!(await tmp.exists())[0]) throw new DriverApiError(404, "UPLOAD_NOT_FOUND", "Dépôt introuvable ou expiré.");

    const db = getAdminFirestore();
    const driverRef = db.collection("drivers").doc(uid);
    assertCanDeposit((await driverRef.get()).data(), kind);

    // L'URL de dépôt reste valable 5 min et peut réécrire le temporaire : tout ce qui suit porte sur
    // la génération lue ici, et les octets contrôlés sont exactement ceux qui sont enregistrés.
    const meta = (await tmp.getMetadata())[0];
    const size = Number(meta.size);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_DOC_BYTES) {
      throw new DriverApiError(400, "INVALID_SIZE", "Fichier vide ou trop volumineux (10 Mo maximum).");
    }
    const pinned = b.file(tempPath(uid, uploadId), { generation: meta.generation });
    const data = (await pinned.download())[0];
    if (data.length === 0 || data.length > MAX_DOC_BYTES) {
      throw new DriverApiError(400, "INVALID_SIZE", "Fichier vide ou trop volumineux (10 Mo maximum).");
    }
    const contentType: DocContentType | null = detectDocType(new Uint8Array(data.subarray(0, 16)));
    if (!contentType) {
      throw new DriverApiError(400, "INVALID_FILE_TYPE", "Le fichier n'est pas un JPG, PNG, HEIC ou PDF valide.");
    }

    // Nouvel objet : seules nos métadonnées (rien n'est repris du client : ni jeton de téléchargement,
    // ni Content-Disposition, ni Content-Encoding). Jamais d'écrasement : en cas de collision de nom, on décale.
    let path = "";
    for (let attempt = 0; attempt < 5 && !created; attempt++) {
      path = `drivers/${uid}/${kind}_${nextStamp()}_${kind}.${DOC_EXTENSIONS[contentType]}`;
      const dest = b.file(path);
      try {
        await dest.save(data, {
          resumable: false,
          preconditionOpts: { ifGenerationMatch: 0 },
          metadata: { contentType, contentDisposition: "attachment", cacheControl: "private, no-store" },
        });
        created = dest;
      } catch (err) {
        if ((err as { code?: number }).code !== 412) throw err;
      }
    }
    if (!created) throw new DriverApiError(503, "UPLOAD_BUSY", "Réessayez dans un instant.");
    const finalPath = path;

    const filename = safeFilename(input.filename, `${kind}.${DOC_EXTENSIONS[contentType]}`);
    let previousPath: string | null;
    try {
      previousPath = await db.runTransaction(async (tx) => {
        const driver = (await tx.get(driverRef)).data();
        assertCanDeposit(driver, kind);
        const at = Timestamp.now();
        const previous = driver?.documents?.[kind]?.path;
        tx.update(driverRef, {
          [`documents.${kind}`]: { path: finalPath, filename, uploadedAt: at, contentType, size: data.length },
          updatedAt: at,
        });
        // Identifiant déterministe : un même dépôt ne peut être finalisé qu'une fois (rejeu, appels parallèles).
        tx.create(db.collection("auditLogs").doc(`driver.document.upload_${uploadId}`), {
          actorUid: uid,
          actorRole: "driver",
          action: "driver.document.upload",
          details: { kind, contentType, size: data.length },
          at,
        });
        return typeof previous === "string" ? previous : null;
      });
    } catch (err) {
      if ((err as { code?: number }).code === 6) {
        throw new DriverApiError(409, "UPLOAD_ALREADY_USED", "Ce dépôt a déjà été finalisé.");
      }
      throw err;
    }
    created = null;
    // Fiche en attente qui remplace un document : l'ancien fichier est supprimé.
    if (previousPath && previousPath.startsWith(`drivers/${uid}/`) && previousPath !== finalPath) {
      await b.file(previousPath).delete({ ignoreNotFound: true }).catch(() => undefined);
    }
    return {
      kind,
      document: { path: finalPath, filename, contentType, size: data.length, uploadedAt: new Date().toISOString() },
    };
  } catch (err) {
    if (created) await created.delete({ ignoreNotFound: true }).catch(() => undefined);
    throw err;
  } finally {
    await tmp.delete({ ignoreNotFound: true }).catch(() => undefined);
  }
}

export async function deleteDocument(uid: string, kind: unknown) {
  const k = cleanKind(kind);
  const db = getAdminFirestore();
  const driverRef = db.collection("drivers").doc(uid);
  const path = await db.runTransaction(async (tx) => {
    const driver = (await tx.get(driverRef)).data();
    if (!driver) throw new DriverApiError(404, "NO_DRIVER", "Fiche chauffeur introuvable.");
    if (driver.status !== "pending") throw new DriverApiError(409, "DOC_LOCKED", LOCKED_MESSAGE);
    const current = driver.documents?.[k]?.path;
    if (typeof current !== "string") throw new DriverApiError(404, "NO_DOCUMENT", "Document introuvable.");
    const at = Timestamp.now();
    tx.update(driverRef, { [`documents.${k}`]: FieldValue.delete(), updatedAt: at });
    tx.set(db.collection("auditLogs").doc(), {
      actorUid: uid,
      actorRole: "driver",
      action: "driver.document.delete",
      details: { kind: k },
      at,
    });
    return current;
  });
  if (path.startsWith(`drivers/${uid}/`)) {
    await bucket().file(path).delete({ ignoreNotFound: true }).catch(() => undefined);
  }
  return { ok: true };
}

// Lecture : URL signée de 5 minutes. `admin` renseigné = lecture par l'admin, journalisée
// avant toute émission d'URL.
export async function createReadUrl(driverUid: string, kind: unknown, admin?: { uid: string }) {
  const k = cleanKind(kind);
  const db = getAdminFirestore();
  const driverRef = db.collection("drivers").doc(driverUid);
  let storedType: unknown;
  const path = await db.runTransaction(async (tx) => {
    const driver = (await tx.get(driverRef)).data();
    if (!driver) throw new DriverApiError(404, "NO_DRIVER", "Fiche chauffeur introuvable.");
    const current = driver.documents?.[k]?.path;
    if (typeof current !== "string" || !current.startsWith(`drivers/${driverUid}/`)) {
      throw new DriverApiError(404, "NO_DOCUMENT", "Document introuvable.");
    }
    storedType = driver.documents[k].contentType;
    if (admin) {
      tx.set(db.collection("auditLogs").doc(), {
        actorUid: admin.uid,
        actorRole: "admin",
        action: "admin.document.read",
        targetUid: driverUid,
        details: { kind: k },
        at: Timestamp.now(),
      });
    }
    return current;
  });
  const expires = Date.now() + SIGNED_URL_TTL_MS;
  // Type et disposition imposés à la réponse : un PDF se télécharge, une image s'affiche ; jamais de HTML.
  const type = isDocContentType(storedType) ? storedType : null;
  const [url] = await bucket()
    .file(path)
    .getSignedUrl({
      version: "v4",
      action: "read",
      expires,
      ...(type
        ? {
            responseType: type,
            responseDisposition: `${type === "application/pdf" ? "attachment" : "inline"}; filename="${k}.${DOC_EXTENSIONS[type]}"`,
          }
        : { responseDisposition: "attachment" }),
    });
  return { url, expiresAt: new Date(expires).toISOString() };
}
