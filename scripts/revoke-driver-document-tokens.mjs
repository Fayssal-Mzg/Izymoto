// Lot M3a (D-021) : révocation des jetons de téléchargement des documents chauffeur déjà déposés.
// Avant M3a, chaque document avait une URL à jeton, lisible par quiconque la possède sans passer par
// les règles. Ce script retire le jeton de chaque fichier de drivers/ et supprime le champ `url`
// des fiches (documents.<type>.url). Les documents restent lisibles par les routes serveur (URL signée 5 min).
//
// À LANCER PAR FAYSSAL, jamais par un agent. Simulation par défaut : rien n'est modifié sans --apply.
//
//   $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\chemin\vers\compte-de-service.json"
//   $env:REVOKE_PROJECT_ID = "izymoto-staging-1dec9"          # ou l'identifiant du projet de production
//   $env:REVOKE_STORAGE_BUCKET = "<bucket>"                     # ex. izymoto-staging-1dec9.firebasestorage.app
//   node scripts/revoke-driver-document-tokens.mjs              # simulation
//   node scripts/revoke-driver-document-tokens.mjs --apply      # exécution
//
// Idempotent : relancer ne trouve plus rien à révoquer. Aucun contenu de fichier n'est lu ni affiché.
import { readFileSync } from "node:fs";
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

function fail(msg) {
  console.error(`\n[revoke] ARRÊT : ${msg}\n`);
  process.exit(1);
}

const apply = process.argv.includes("--apply");
const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

const projectId = process.env.REVOKE_PROJECT_ID ?? (emulator ? "demo-izymoto" : "");
if (!projectId) fail("REVOKE_PROJECT_ID manquant.");
if (emulator && !projectId.startsWith("demo-")) fail("sur l'émulateur, le projet doit commencer par demo-.");
if (emulator && !process.env.FIREBASE_STORAGE_EMULATOR_HOST) fail("sur l'émulateur, FIREBASE_STORAGE_EMULATOR_HOST est requis (sinon le bucket visé serait le vrai).");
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
const bucketName = process.env.REVOKE_STORAGE_BUCKET || (emulator ? `${projectId}.appspot.com` : "");
if (!bucketName) fail("REVOKE_STORAGE_BUCKET manquant.");

const app = initializeApp({
  projectId,
  storageBucket: bucketName,
  ...(emulator ? {} : { credential: applicationDefault() }),
});
const db = getFirestore(app);
const bucket = getStorage(app).bucket();

console.log(`[revoke] projet ${projectId}, bucket ${bucketName}, mode ${apply ? "EXÉCUTION" : "SIMULATION (aucune modification)"}`);

// 1. Fichiers de drivers/ qui portent un jeton de téléchargement.
const [files] = await bucket.getFiles({ prefix: "drivers/" });
let withToken = 0;
let revoked = 0;
let stillTokened = 0;
for (const file of files) {
  const token = file.metadata?.metadata?.firebaseStorageDownloadTokens;
  if (!token) continue;
  withToken++;
  if (!apply) continue;
  await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: null } });
  // Relecture : on ne déclare révoqué que ce qui l'est réellement.
  const [after] = await file.getMetadata();
  if (after.metadata?.firebaseStorageDownloadTokens) stillTokened++;
  else revoked++;
}
console.log(`[revoke] fichiers : ${files.length} examinés, ${withToken} avec jeton${apply ? `, ${revoked} révoqués` : ""}`);
if (stillTokened > 0) {
  console.error(`[revoke] ATTENTION : ${stillTokened} fichier(s) portent encore un jeton après la mise à jour (à vérifier dans la console Firebase).`);
  process.exitCode = 2;
}

// 2. Champ `url` des fiches chauffeur (documents.<type>.url).
const drivers = await db.collection("drivers").get();
let withUrl = 0;
let cleaned = 0;
for (const snap of drivers.docs) {
  const documents = snap.data().documents ?? {};
  const updates = {};
  for (const [kind, value] of Object.entries(documents)) {
    if (value && typeof value === "object" && "url" in value) updates[`documents.${kind}.url`] = FieldValue.delete();
  }
  const count = Object.keys(updates).length;
  if (count === 0) continue;
  withUrl += count;
  if (!apply) continue;
  await snap.ref.update(updates);
  cleaned += count;
}
console.log(`[revoke] fiches : ${drivers.size} examinées, ${withUrl} champ(s) url${apply ? `, ${cleaned} supprimé(s)` : ""}`);

if (!apply) console.log("\n[revoke] Simulation terminée. Relancez avec --apply pour exécuter.");
else console.log("\n[revoke] Terminé.");
