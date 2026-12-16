import { Timestamp, type DocumentData } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { isValidLatLng } from "@/lib/pricing";
import { fail } from "@/lib/client/route";
import { SAVED_PLACES_MAX } from "@/lib/client/pricingConfig";
import { cleanText } from "@/lib/client/text";

// Lieux enregistrés (lot M4a) : `users/{uid}/savedPlaces/{id}`, Admin SDK seulement (règles
// Firestore inchangées : refus par défaut). `home` et `work` sont uniques par compte.

const KINDS = new Set(["home", "work", "other"]);
const ID_RE = /^[A-Za-z0-9]{1,40}$/;

const col = (uid: string) => getAdminFirestore().collection("users").doc(uid).collection("savedPlaces");

const view = (id: string, d: DocumentData) => ({
  id,
  kind: d.kind,
  label: d.label,
  address: d.address,
  lat: d.lat,
  lng: d.lng,
  createdAt: d.createdAt instanceof Timestamp ? d.createdAt.toDate().toISOString() : null,
});

function parse(body: Record<string, unknown>) {
  const kind = body.kind === undefined ? "other" : body.kind;
  if (typeof kind !== "string" || !KINDS.has(kind)) return fail(400, "invalid_request", "Type de lieu invalide.");
  const label = typeof body.label === "string" ? cleanText(body.label).trim() : "";
  if (label.length < 1 || label.length > 40) return fail(400, "invalid_request", "Nom du lieu : 1 à 40 caractères.");
  const address = typeof body.address === "string" ? cleanText(body.address).trim() : "";
  if (address.length < 1 || address.length > 300) return fail(400, "invalid_request", "Adresse : 1 à 300 caractères.");
  if (!isValidLatLng({ lat: body.lat, lng: body.lng })) return fail(400, "invalid_request", "Coordonnées invalides.");
  return { kind, label, address, lat: body.lat as number, lng: body.lng as number };
}

export async function listPlaces(uid: string) {
  const snap = await col(uid).get();
  const places = snap.docs.map((d) => view(d.id, d.data()));
  places.sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
  return { places };
}

export async function createPlace(uid: string, body: Record<string, unknown>) {
  const p = parse(body);
  const db = getAdminFirestore();
  return db.runTransaction(async (tx) => {
    // Comptage par agrégation (aucun document lu) ; `home` / `work` : le nouveau remplace l'ancien.
    const total = (await tx.get(col(uid).count())).data().count;
    const same = p.kind === "other" ? [] : (await tx.get(col(uid).where("kind", "==", p.kind))).docs;
    if (total - same.length >= SAVED_PLACES_MAX) return fail(409, "limit_reached", `Vous pouvez enregistrer ${SAVED_PLACES_MAX} lieux au plus.`);
    for (const d of same) tx.delete(d.ref);
    const ref = col(uid).doc();
    const data = { ...p, createdAt: Timestamp.now() };
    tx.set(ref, data);
    return { place: view(ref.id, data) };
  });
}

export async function updatePlace(uid: string, idRaw: unknown, body: Record<string, unknown>) {
  if (typeof idRaw !== "string" || !ID_RE.test(idRaw)) return fail(404, "not_found", "Lieu introuvable.");
  const p = parse(body);
  const db = getAdminFirestore();
  return db.runTransaction(async (tx) => {
    const ref = col(uid).doc(idRaw);
    const cur = await tx.get(ref);
    if (!cur.exists) return fail(404, "not_found", "Lieu introuvable.");
    if (p.kind !== "other" && cur.data()!.kind !== p.kind) {
      const all = await tx.get(col(uid).where("kind", "==", p.kind));
      for (const d of all.docs) if (d.id !== idRaw) tx.delete(d.ref);
    }
    tx.update(ref, p);
    return { place: view(ref.id, { ...cur.data(), ...p }) };
  });
}

export async function deletePlace(uid: string, idRaw: unknown) {
  if (typeof idRaw !== "string" || !ID_RE.test(idRaw)) return fail(404, "not_found", "Lieu introuvable.");
  const ref = col(uid).doc(idRaw);
  const snap = await ref.get();
  if (!snap.exists) return fail(404, "not_found", "Lieu introuvable.");
  await ref.delete();
  return { deleted: true };
}
