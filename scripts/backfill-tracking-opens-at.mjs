// Lot M3b (D-023) : pose `trackingOpensAt` sur les courses déjà assignées avant le déploiement de M3b.
// Sans ce champ, une course assignée dont `reservationDate` est une chaîne (portefeuille, hybride)
// ouvrirait le partage de position tout de suite au lieu de 60 min avant le départ.
// Même calcul que l'acceptation (`trackingOpensAtFor`, lib/rides/location.ts).
//
// À LANCER PAR FAYSSAL, jamais par un agent, AVANT ou JUSTE APRÈS le déploiement des règles M3b.
// Simulation par défaut : rien n'est modifié sans --apply.
//
//   $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\chemin\vers\compte-de-service.json"
//   $env:BACKFILL_PROJECT_ID = "izymoto-staging-1dec9"          # puis l'identifiant du projet de production
//   node scripts/backfill-tracking-opens-at.mjs                 # simulation
//   node scripts/backfill-tracking-opens-at.mjs --apply         # exécution
//
// Node 22.18 ou plus (chargement du TypeScript du serveur). Idempotent : une course qui a déjà le champ
// n'est pas touchée. Seules les courses au statut `assigned` sont concernées (`in_progress` partage
// toujours). Une date illisible n'est pas modifiée (comportement actuel : partage ouvert) et est signalée
// par son identifiant. Aucune adresse ni donnée personnelle n'est affichée.
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

register("./lib/ts-alias-loader.mjs", import.meta.url);

function fail(msg) {
  console.error(`\n[backfill] ARRÊT : ${msg}\n`);
  process.exit(1);
}

const apply = process.argv.includes("--apply");
const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

const projectId = process.env.BACKFILL_PROJECT_ID ?? (emulator ? "demo-izymoto" : "");
if (!projectId) fail("BACKFILL_PROJECT_ID manquant.");
if (emulator && !projectId.startsWith("demo-")) fail("sur l'émulateur, le projet doit commencer par demo-.");
if (!emulator) {
  const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!credPath) fail("GOOGLE_APPLICATION_CREDENTIALS manquant (chemin du JSON du compte de service).");
  let credProject;
  try {
    credProject = JSON.parse(readFileSync(credPath, "utf8")).project_id;
  } catch {
    fail("fichier du compte de service illisible.");
  }
  if (credProject !== projectId) fail(`le compte de service appartient à "${credProject}", pas à "${projectId}".`);
}

let location;
try {
  location = await import("../lib/rides/location.ts");
} catch (e) {
  fail(`lib/rides/location.ts illisible (Node 22.18 ou plus requis : ${process.version}) : ${e?.message ?? e}`);
}
const { trackingOpensAtFor } = location;

const app = initializeApp({ projectId, ...(emulator ? {} : { credential: applicationDefault() }) });
const db = getFirestore(app);

console.log(`[backfill] projet ${projectId}, mode ${apply ? "EXÉCUTION" : "SIMULATION (aucune modification)"}`);

const assigned = await db.collection("bookings").where("status", "==", "assigned").get();
let already = 0;
let toSet = 0;
let written = 0;
let skippedChanged = 0;
const unreadable = [];

for (const snap of assigned.docs) {
  const b = snap.data();
  if (b.trackingOpensAt != null) {
    already++;
    continue;
  }
  const { opensAt, fallback } = trackingOpensAtFor(b.reservationDate);
  if (fallback) {
    unreadable.push(snap.id);
    continue;
  }
  toSet++;
  if (!apply) continue;
  // Transaction : la course a pu être libérée, terminée ou réacceptée entre la lecture et l'écriture.
  const done = await db.runTransaction(async (tx) => {
    const cur = await tx.get(snap.ref);
    const d = cur.data();
    if (!cur.exists || d.status !== "assigned" || d.trackingOpensAt != null || d.driverId !== b.driverId) return false;
    tx.update(snap.ref, { trackingOpensAt: opensAt });
    return true;
  });
  if (done) written++;
  else skippedChanged++;
}

console.log(
  `[backfill] courses assignées : ${assigned.size} ; déjà renseignées : ${already} ; à renseigner : ${toSet}` +
    (apply ? ` ; écrites : ${written} ; modifiées entre-temps (ignorées) : ${skippedChanged}` : ""),
);
if (unreadable.length > 0) {
  console.warn(`[backfill] date de départ illisible (non modifiées, partage ouvert) : ${unreadable.join(", ")}`);
}
if (!apply) console.log("\n[backfill] Simulation terminée. Relancez avec --apply pour exécuter.");
else console.log("\n[backfill] Terminé.");
