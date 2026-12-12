import { Timestamp } from "firebase-admin/firestore";
import { getAdminFirestore } from "@/lib/firebase/admin-server";
import { DriverApiError } from "@/lib/drivers/errors";

// Mise en service / hors service du chauffeur (lot M3a, D-021) : écrite par le serveur,
// le chauffeur étant identifié par son jeton. Hors service reste possible en pleine course
// (la course continue) ; en service exige une fiche validée.

export async function setAvailability(driverUid: string, value: unknown): Promise<{ availability: "online" | "offline" }> {
  if (value !== "online" && value !== "offline") {
    throw new DriverApiError(400, "INVALID_AVAILABILITY", "Disponibilité invalide.");
  }
  const db = getAdminFirestore();
  const ref = db.collection("drivers").doc(driverUid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const driver = snap.data();
    if (!driver) throw new DriverApiError(404, "NO_DRIVER", "Fiche chauffeur introuvable.");
    if (value === "online" && driver.status !== "active") {
      throw new DriverApiError(403, "DRIVER_NOT_ACTIVE", "Votre compte chauffeur n'est pas validé.");
    }
    if (driver.availability === value) return;
    const from = driver.availability === "online" ? "online" : "offline";
    const at = Timestamp.now();
    tx.update(ref, { availability: value, updatedAt: at });
    tx.set(db.collection("auditLogs").doc(), {
      actorUid: driverUid,
      actorRole: "driver",
      action: "driver.availability",
      details: { from, to: value },
      at,
    });
  });
  return { availability: value };
}
