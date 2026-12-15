// lib/firebase/drivers.ts
// CRUD profil chauffeur. Disponibilité et documents passent par les routes serveur (lot M3a).
// Le doc users/{uid}.role pilote le contrôle d'accès, drivers/{uid} contient
// la fiche sensible (KYC, RIB, permis). Aucune donnée sensible sur users.

import { db } from "@/lib/firebaseConfig";
import {
  doc,
  setDoc,
  writeBatch,
  getDoc,
  updateDoc,
  collection,
  getDocs,
  query,
  where,
  orderBy,
  serverTimestamp,
  Timestamp,
} from "firebase/firestore";
import { getAuth } from "firebase/auth";
import { REQUIRED_DOCS, DOC_LABELS, type DocKind } from "@/lib/drivers/documents";

export { REQUIRED_DOCS, DOC_LABELS };
export type { DocKind };

export type DriverStatus = "pending" | "active" | "suspended" | "rejected";
export type DriverAvailability = "online" | "offline";

export interface DriverDocument {
  path: string;
  uploadedAt: Date;
  filename: string;
}

export interface DriverMoto {
  brand: string;
  model: string;
  year: number | null;
  plate: string;
  color: string;
}

export interface DriverBankInfo {
  iban: string;
  bic: string;
  accountHolder: string;
}

export interface DriverProfile {
  uid: string;
  email: string;
  status: DriverStatus;
  availability: DriverAvailability;

  firstName: string;
  lastName: string;
  phone: string;
  dateOfBirth: string | null;
  address: string;

  legalForm: "auto-entrepreneur" | "sasu" | "eurl" | "other" | null;
  companyName: string;
  siret: string;
  vatNumber: string;

  licenseNumber: string;
  licenseDeliveryDate: string | null;

  moto: DriverMoto;
  bank: DriverBankInfo;

  documents: Partial<Record<DocKind, DriverDocument>>;

  acceptedAt: Date | null;
  rejectedAt: Date | null;
  rejectionReason: string;

  createdAt: Date | null;
  updatedAt: Date | null;

  stats: {
    totalRides: number;
    totalEarningsCents: number;
  };
}

export const EMPTY_DRIVER: Omit<DriverProfile, "uid" | "email" | "createdAt" | "updatedAt"> = {
  status: "pending",
  availability: "offline",
  firstName: "",
  lastName: "",
  phone: "",
  dateOfBirth: null,
  address: "",
  legalForm: null,
  companyName: "",
  siret: "",
  vatNumber: "",
  licenseNumber: "",
  licenseDeliveryDate: null,
  moto: { brand: "", model: "", year: null, plate: "", color: "" },
  bank: { iban: "", bic: "", accountHolder: "" },
  documents: {},
  acceptedAt: null,
  rejectedAt: null,
  rejectionReason: "",
  stats: { totalRides: 0, totalEarningsCents: 0 },
};

function coerceDate(value: any): Date | null {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "object" && typeof value.seconds === "number") {
    return new Date(value.seconds * 1000);
  }
  return null;
}

function hydrateDriver(uid: string, data: any): DriverProfile {
  const docs: Partial<Record<DocKind, DriverDocument>> = {};
  if (data.documents) {
    for (const key of Object.keys(data.documents) as DocKind[]) {
      const d = data.documents[key];
      if (!d) continue;
      if (typeof d.path !== "string") continue;
      docs[key] = {
        path: d.path,
        filename: d.filename ?? "",
        uploadedAt: coerceDate(d.uploadedAt) ?? new Date(),
      };
    }
  }
  return {
    uid,
    email: data.email ?? "",
    status: (data.status as DriverStatus) ?? "pending",
    availability: (data.availability as DriverAvailability) ?? "offline",
    firstName: data.firstName ?? "",
    lastName: data.lastName ?? "",
    phone: data.phone ?? "",
    dateOfBirth: data.dateOfBirth ?? null,
    address: data.address ?? "",
    legalForm: data.legalForm ?? null,
    companyName: data.companyName ?? "",
    siret: data.siret ?? "",
    vatNumber: data.vatNumber ?? "",
    licenseNumber: data.licenseNumber ?? "",
    licenseDeliveryDate: data.licenseDeliveryDate ?? null,
    moto: {
      brand: data.moto?.brand ?? "",
      model: data.moto?.model ?? "",
      year: data.moto?.year ?? null,
      plate: data.moto?.plate ?? "",
      color: data.moto?.color ?? "",
    },
    bank: {
      iban: data.bank?.iban ?? "",
      bic: data.bank?.bic ?? "",
      accountHolder: data.bank?.accountHolder ?? "",
    },
    documents: docs,
    acceptedAt: coerceDate(data.acceptedAt),
    rejectedAt: coerceDate(data.rejectedAt),
    rejectionReason: data.rejectionReason ?? "",
    createdAt: coerceDate(data.createdAt),
    updatedAt: coerceDate(data.updatedAt),
    stats: {
      totalRides: data.stats?.totalRides ?? 0,
      totalEarningsCents: data.stats?.totalEarningsCents ?? 0,
    },
  };
}

export async function createDriverProfile(
  uid: string,
  email: string,
  initial: Partial<Omit<DriverProfile, "bank">> = {}
): Promise<void> {
  await setDoc(doc(db, "drivers", uid), {
    uid,
    email,
    ...EMPTY_DRIVER,
    ...initial,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

// users/{uid} (role driver) + drivers/{uid} dans un même lot : les règles n'acceptent
// role "driver" que si la fiche existe après l'écriture.
export async function createDriverAccount(
  uid: string,
  email: string,
  userData: Record<string, unknown>,
  mergeUser = false
): Promise<void> {
  const batch = writeBatch(db);
  batch.set(doc(db, "users", uid), { ...userData, role: "driver" }, { merge: mergeUser });
  batch.set(doc(db, "drivers", uid), {
    uid,
    email,
    ...EMPTY_DRIVER,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await batch.commit();
}

export async function getDriverProfile(uid: string): Promise<DriverProfile | null> {
  const snap = await getDoc(doc(db, "drivers", uid));
  if (!snap.exists()) return null;
  return hydrateDriver(uid, snap.data());
}

export async function updateDriverProfile(
  uid: string,
  patch: Partial<Omit<DriverProfile, "uid" | "documents" | "bank">>
): Promise<void> {
  await updateDoc(doc(db, "drivers", uid), {
    ...patch,
    updatedAt: serverTimestamp(),
  });
}

// Erreur d'une route chauffeur : `code` permet à l'interface de réagir (ex. RECENT_LOGIN_REQUIRED).
export class DriverApiClientError extends Error {
  constructor(message: string, public code?: string, public status?: number) {
    super(message);
    this.name = "DriverApiClientError";
  }
}

// Appel d'une route chauffeur : l'identité vient du jeton, jamais d'une valeur envoyée.
async function driverApi<T>(path: string, init: { method: string; body?: unknown }): Promise<T> {
  const user = getAuth().currentUser;
  if (!user) throw new Error("Session expirée : reconnectez-vous.");
  const res = await fetch(path, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${await user.getIdToken()}`,
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new DriverApiClientError(data.error || "Erreur serveur", data.code, res.status);
  return data as T;
}

// --- Coordonnées bancaires (lot « IBAN journalisé ») : écriture par la route serveur uniquement ---

export interface BankView {
  ibanMasked: string | null;
  bic: string;
  accountHolder: string;
  updatedAt: string;
}

export interface BankInput {
  iban: string;
  bic?: string;
  accountHolder: string;
}

export interface BankHistoryEntry {
  id: string;
  action: string;
  actorUid: string;
  actorRole: string;
  at: string;
  details: {
    from?: { ibanMasked: string | null; country: string | null };
    to?: { ibanMasked: string | null; country: string | null };
    bicChanged?: boolean;
    holderChanged?: boolean;
    firstEntry?: boolean;
    reason?: string;
    ibanSharedWithOtherDriver?: boolean;
  };
}

export const driverBankApi = {
  setDriverBank: (input: BankInput) =>
    driverApi<{ changed: boolean; notified?: boolean; bank: BankView }>("/api/driver/bank", { method: "POST", body: input }),
  getDriverBankAsAdmin: (uid: string) =>
    driverApi<{ iban: string; bic: string; accountHolder: string }>(`/api/admin/drivers/${encodeURIComponent(uid)}/bank`, { method: "GET" }),
  setDriverBankAsAdmin: (uid: string, input: BankInput & { reason: string }) =>
    driverApi<{ changed: boolean; notified?: boolean; bank: BankView }>(`/api/admin/drivers/${encodeURIComponent(uid)}/bank`, {
      method: "POST",
      body: input,
    }),
  getDriverBankHistory: (uid: string) =>
    driverApi<{ entries: BankHistoryEntry[] }>(`/api/admin/drivers/${encodeURIComponent(uid)}/bank/history`, { method: "GET" }),
};

// Le paramètre uid est conservé pour les appelants : le serveur identifie le chauffeur par son jeton.
export async function setDriverAvailability(
  _uid: string,
  availability: DriverAvailability
): Promise<void> {
  await driverApi("/api/driver/availability", { method: "POST", body: { availability } });
}

const CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  heic: "image/heic",
  heif: "image/heic",
};

// Dépôt en deux temps : le serveur délivre une URL signée (type et taille imposés), le fichier
// part directement vers Storage, puis le serveur contrôle le contenu réel et met la fiche à jour.
export async function uploadDriverDocument(
  _uid: string,
  kind: DocKind,
  file: File
): Promise<DriverDocument> {
  // file.type est souvent vide (HEIC sous Windows) ou non standard (image/jpg) : on déduit de l'extension.
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const contentType = CONTENT_TYPES[ext] ?? file.type;
  const slot = await driverApi<{ uploadId: string; url: string; headers: Record<string, string> }>(
    "/api/driver/documents/upload-url",
    { method: "POST", body: { kind, contentType, size: file.size } }
  );
  const put = await fetch(slot.url, { method: "PUT", headers: slot.headers, body: file });
  if (!put.ok) throw new Error("Échec de l'envoi du fichier. Réessayez.");
  const res = await driverApi<{ document: { path: string; filename: string; uploadedAt: string } }>(
    "/api/driver/documents/finalize",
    { method: "POST", body: { uploadId: slot.uploadId, kind, filename: file.name } }
  );
  return {
    path: res.document.path,
    filename: res.document.filename,
    uploadedAt: new Date(res.document.uploadedAt),
  };
}

export async function deleteDriverDocument(_uid: string, kind: DocKind, _path?: string): Promise<void> {
  await driverApi("/api/driver/documents", { method: "DELETE", body: { kind } });
}

// URL de lecture signée (5 minutes) : demandée au clic, jamais stockée.
export async function getDriverDocumentUrl(kind: DocKind): Promise<string> {
  return (await driverApi<{ url: string }>(`/api/driver/documents/${kind}`, { method: "GET" })).url;
}

export async function getDriverDocumentUrlAsAdmin(uid: string, kind: DocKind): Promise<string> {
  const res = await driverApi<{ url: string }>(`/api/admin/drivers/${encodeURIComponent(uid)}/documents/${kind}`, {
    method: "GET",
  });
  return res.url;
}

export function hasRequiredDocs(driver: DriverProfile): boolean {
  return REQUIRED_DOCS.every((k) => Boolean(driver.documents[k]?.path));
}

export function missingDocs(driver: DriverProfile): DocKind[] {
  return REQUIRED_DOCS.filter((k) => !driver.documents[k]?.path);
}

// --- Admin ---

export async function listDrivers(statusFilter?: DriverStatus): Promise<DriverProfile[]> {
  const ref = collection(db, "drivers");
  const q = statusFilter
    ? query(ref, where("status", "==", statusFilter), orderBy("createdAt", "desc"))
    : query(ref, orderBy("createdAt", "desc"));
  const snap = await getDocs(q);
  return snap.docs.map((d) => hydrateDriver(d.id, d.data()));
}

export async function approveDriver(uid: string): Promise<void> {
  await updateDoc(doc(db, "drivers", uid), {
    status: "active",
    acceptedAt: Timestamp.now(),
    rejectionReason: "",
    updatedAt: serverTimestamp(),
  });
}

// D-031 : le refus remet users/{uid}.role à « client » (le candidat refusé peut utiliser l'appli Client).
// Fiche et profil partent dans un même lot : en cas d'échec, rien n'est écrit. Un admin ou un autre
// rôle que « driver » n'est jamais modifié.
export async function rejectDriver(uid: string, reason: string): Promise<void> {
  const userRef = doc(db, "users", uid);
  const userSnap = await getDoc(userRef);
  const u = userSnap.exists() ? userSnap.data() : null;
  const batch = writeBatch(db);
  batch.update(doc(db, "drivers", uid), {
    status: "rejected",
    rejectedAt: Timestamp.now(),
    rejectionReason: reason,
    availability: "offline",
    updatedAt: serverTimestamp(),
  });
  if (u && u.role === "driver" && u.isAdmin !== true) {
    batch.set(userRef, { role: "client", updatedAt: serverTimestamp() }, { merge: true });
  }
  await batch.commit();
}

export async function suspendDriver(uid: string, reason: string): Promise<void> {
  await updateDoc(doc(db, "drivers", uid), {
    status: "suspended",
    rejectionReason: reason,
    availability: "offline",
    updatedAt: serverTimestamp(),
  });
}

// Réactivation : un refusé repasse « driver » (son rôle avait été remis à « client » au refus).
export async function reinstateDriver(uid: string): Promise<void> {
  const userRef = doc(db, "users", uid);
  const userSnap = await getDoc(userRef);
  const u = userSnap.exists() ? userSnap.data() : null;
  const batch = writeBatch(db);
  batch.update(doc(db, "drivers", uid), {
    status: "active",
    rejectionReason: "",
    updatedAt: serverTimestamp(),
  });
  if (u && u.role === "client" && u.isAdmin !== true) {
    batch.set(userRef, { role: "driver", updatedAt: serverTimestamp() }, { merge: true });
  }
  await batch.commit();
}
