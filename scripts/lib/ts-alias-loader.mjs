// Chargeur Node pour les scripts hors Next.js qui réutilisent du code serveur TypeScript
// (ex. scripts/seed-staging.mjs -> lib/rides/pool.ts). Node >= 22.18 retire lui-même les types ;
// il manque seulement l'alias « @/ » (racine du dépôt) et les imports sans extension.
// Usage : register("./lib/ts-alias-loader.mjs", import.meta.url) avant tout import dynamique de lib/.
import { existsSync, statSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXTENSIONS = [".ts", ".tsx", ".js", ".mjs"];

function tryFile(base) {
  const isFile = (p) => existsSync(p) && statSync(p).isFile();
  if (isFile(base)) return base;
  for (const ext of EXTENSIONS) if (isFile(base + ext)) return base + ext;
  for (const ext of EXTENSIONS) if (isFile(resolvePath(base, "index" + ext))) return resolvePath(base, "index" + ext);
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  let base = null;
  if (specifier.startsWith("@/")) base = resolvePath(ROOT, specifier.slice(2));
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
    const parent = fileURLToPath(context.parentURL);
    // Uniquement le code du dépôt (jamais node_modules).
    if (parent.startsWith(ROOT) && !parent.includes("node_modules")) base = resolvePath(dirname(parent), specifier);
  }
  if (base) {
    const found = tryFile(base);
    if (found) return nextResolve(pathToFileURL(found).href, context);
  }
  return nextResolve(specifier, context);
}
