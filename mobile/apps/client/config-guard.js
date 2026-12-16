// Garde-fou de configuration (lot M3) : une compilation de profil `preview` ou `development`
// ne doit jamais viser la production. Miroir de la garde « production » de app.config.ts.
//
// Fichier JavaScript volontairement : le chargeur de app.config.ts d'Expo ne transpile pas les autres
// fichiers TypeScript importés. Types dans config-guard.d.ts. Fonctions pures, aucun accès à l'environnement.

const PRODUCTION_FIREBASE_PROJECT = "izymoto";
const PRODUCTION_DOMAIN = "izymoto.com";
const GUARDED_PROFILES = ["preview", "development"];

const normalize = (value) => String(value ?? "").trim().toLowerCase();

const isProductionHost = (hostname) => {
  const host = String(hostname).toLowerCase().replace(/\.+$/, "");
  return host === PRODUCTION_DOMAIN || host.endsWith(`.${PRODUCTION_DOMAIN}`);
};

/**
 * Vrai si l'URL vise izymoto.com ou un de ses sous-domaines (schéma, port, chemin, requête, point final ignorés).
 * URL illisible (port invalide, schéma mal formé...) : vrai aussi, par prudence. Les formes « http:izymoto.com »
 * et « https:/izymoto.com » sont lues une seconde fois sans leur schéma.
 */
function targetsProductionHost(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return false;
  let hostname;
  try {
    hostname = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`).hostname;
  } catch {
    return true;
  }
  if (isProductionHost(hostname)) return true;
  const withoutScheme = /^[a-z][a-z0-9+.-]*:\/*(.*)$/i.exec(value)?.[1];
  if (withoutScheme) {
    try {
      if (isProductionHost(new URL(`https://${withoutScheme}`).hostname)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

// Valeurs Firebase propres au projet de production (configuration publique, aucun secret).
const PRODUCTION_AUTH_DOMAINS = ["izymoto.firebaseapp.com", "izymoto.web.app"];
const PRODUCTION_STORAGE_BUCKETS = ["izymoto.appspot.com", "izymoto.firebasestorage.app"];
const normalizeHost = (value) => normalize(value).replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/\/.*$/, "").replace(/\.+$/, "");

/**
 * Liste des problèmes (vide si la configuration est acceptable). Le profil de compilation ET le canal
 * de mises à jour (figé dans la compilation native) sont tous deux contrôlés, en minuscules.
 */
function nonProductionConfigProblems({ profile, channel, firebaseProjectId, apiBaseUrl }) {
  if (![profile, channel].some((p) => GUARDED_PROFILES.includes(normalize(p)))) return [];
  const problems = [];
  if (normalize(firebaseProjectId) === PRODUCTION_FIREBASE_PROJECT) {
    problems.push(`EXPO_PUBLIC_FIREBASE_PROJECT_ID vise le projet de production (« ${PRODUCTION_FIREBASE_PROJECT} »)`);
  }
  if (targetsProductionHost(apiBaseUrl)) {
    problems.push(`EXPO_PUBLIC_API_BASE_URL vise la production (${PRODUCTION_DOMAIN})`);
  }
  return problems;
}

/** Lève une erreur si un profil preview / development vise la production. */
function assertNonProductionConfig(input) {
  const problems = nonProductionConfigProblems(input);
  if (problems.length > 0) {
    throw new Error(
      `Compilation « ${input.profile ?? input.channel} » refusée : ${problems.join(" ; ")}. Les profils preview et development utilisent le staging (voir mobile/README.md, « Tester sur staging »).`
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Variante de l'appli (« staging » ou « prod »), lot M3-variant-staging.
// La variante fixe l'identité de l'appli (package, schéma, liens https) ; le profil EAS fixe la
// destination de la compilation. Les deux, et l'environnement visé, doivent concorder.

const PRODUCTION_API_URL = "https://izymoto.com";
const VARIANTS = ["staging", "prod"];
// Profil de compilation -> variante attendue.
const VARIANT_OF_PROFILE = { production: "prod", preview: "staging", development: "staging" };
// Le canal de mises à jour porte le nom du profil (eas.json) : mêmes correspondances.

/**
 * Variante retenue. Dans une compilation EAS (profil connu), APP_VARIANT est obligatoire. Hors EAS
 * (expo start local, tests, prebuild à la main), variante absente = « staging » : le défaut le plus
 * sûr, car il ne peut ni prendre l'identité de production (package, liens izymoto.com) ni la
 * contaminer ; une configuration de production tournant avec ce défaut est refusée par le garde-fou.
 */
function resolveAppVariant({ variant, profile }) {
  const v = normalize(variant);
  if (v === "") {
    if (normalize(profile) !== "") {
      throw new Error(
        `APP_VARIANT est obligatoire pour une compilation EAS (profil « ${String(profile).trim()} ») : valeurs admises « staging » ou « prod ». Voir eas.json.`
      );
    }
    return "staging";
  }
  if (!VARIANTS.includes(v)) {
    throw new Error(`APP_VARIANT « ${String(variant).trim()} » invalide : valeurs admises « staging » ou « prod ».`);
  }
  return v;
}

/**
 * Problèmes de cohérence variante / profil / canal / environnement (liste vide si tout concorde).
 * Utilisé à la configuration (app.config.ts) et au lancement de l'appli.
 */
function variantConfigProblems({ variant, profile, channel, firebaseProjectId, apiBaseUrl, authDomain, storageBucket }) {
  const problems = [];
  const v = normalize(variant);
  if (!VARIANTS.includes(v)) {
    return [`variante d'appli inconnue ou absente (« ${String(variant ?? "")} ») : attendu « staging » ou « prod »`];
  }
  for (const [label, raw] of [["profil", profile], ["canal de mises à jour", channel]]) {
    const name = normalize(raw);
    if (name === "") continue;
    const expected = VARIANT_OF_PROFILE[name];
    if (expected === undefined) {
      if (label === "profil") problems.push(`profil de compilation inconnu « ${name} » (attendu : production, preview ou development)`);
      continue;
    }
    if (expected !== v) {
      problems.push(`la variante « ${v} » est incompatible avec le ${label} « ${name} » (variante attendue : « ${expected} »)`);
    }
  }
  if (v === "staging") {
    if (normalize(firebaseProjectId) === PRODUCTION_FIREBASE_PROJECT) {
      problems.push(`la variante staging vise le projet Firebase de production (EXPO_PUBLIC_FIREBASE_PROJECT_ID = « ${PRODUCTION_FIREBASE_PROJECT} »)`);
    }
    if (targetsProductionHost(apiBaseUrl)) {
      problems.push(`la variante staging vise le serveur de production (EXPO_PUBLIC_API_BASE_URL sur ${PRODUCTION_DOMAIN})`);
    }
    if (PRODUCTION_AUTH_DOMAINS.includes(normalizeHost(authDomain))) {
      problems.push(`la variante staging vise le domaine d'authentification de production (EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN = « ${String(authDomain).trim()} »)`);
    }
    if (PRODUCTION_STORAGE_BUCKETS.includes(normalizeHost(storageBucket))) {
      problems.push(`la variante staging vise le stockage de production (EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET = « ${String(storageBucket).trim()} »)`);
    }
  } else {
    if (!PRODUCTION_AUTH_DOMAINS.includes(normalizeHost(authDomain))) {
      problems.push(`la variante prod exige le domaine d'authentification du projet « ${PRODUCTION_FIREBASE_PROJECT} » (EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN = « ${String(authDomain ?? "")} »)`);
    }
    // Le stockage n'est pas obligatoire : absent toléré, présent il doit être celui de la production.
    if (normalize(storageBucket) !== "" && !PRODUCTION_STORAGE_BUCKETS.includes(normalizeHost(storageBucket))) {
      problems.push(`la variante prod exige le stockage du projet « ${PRODUCTION_FIREBASE_PROJECT} » (EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET = « ${String(storageBucket).trim()} »)`);
    }
    if (normalize(firebaseProjectId) !== PRODUCTION_FIREBASE_PROJECT) {
      problems.push(`la variante prod exige le projet Firebase « ${PRODUCTION_FIREBASE_PROJECT} » (EXPO_PUBLIC_FIREBASE_PROJECT_ID = « ${String(firebaseProjectId ?? "")} »)`);
    }
    if (String(apiBaseUrl ?? "") !== PRODUCTION_API_URL) {
      problems.push(`la variante prod exige EXPO_PUBLIC_API_BASE_URL = ${PRODUCTION_API_URL} (valeur : « ${String(apiBaseUrl ?? "")} »)`);
    }
  }
  return problems;
}

/** Lève une erreur claire si variante, profil et environnement ne concordent pas. */
function assertVariantConfig(input) {
  const problems = variantConfigProblems(input);
  if (problems.length > 0) {
    throw new Error(
      `Configuration refusée (variante « ${input.variant ?? ""} », profil « ${input.profile ?? input.channel ?? "aucun"} ») : ${problems.join(" ; ")}. Voir mobile/README.md, « Variante staging ».`
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Clé publiable Stripe (M4d). Seule une clé `pk_test_` ou `pk_live_` est acceptable (une clé secrète `sk_` ou `rk_`
// collée par erreur dans EXPO_PUBLIC_* est refusée) ; une clé `pk_live_` n'est admise que dans la variante prod, qui refuse à son tour `pk_test_`.
// Absente : aucun problème ici (le paiement est alors indisponible ; la production l'exige via app.config.ts).

/** Problèmes de la clé publiable Stripe pour la variante donnée (liste vide si acceptable ou absente). */
function stripeKeyProblems({ variant, publishableKey }) {
  const key = String(publishableKey ?? "").trim();
  if (key === "") return [];
  if (!/^pk_(test|live)_[A-Za-z0-9]+$/.test(key)) {
    return ["EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY n'est pas une clé publiable Stripe (pk_test_… ou pk_live_…)"];
  }
  if (key.startsWith("pk_live_") && normalize(variant) !== "prod") {
    return ["la variante " + (normalize(variant) || "inconnue") + " ne doit jamais porter une clé Stripe de production (pk_live_)"];
  }
  if (key.startsWith("pk_test_") && normalize(variant) === "prod") {
    return ["la variante prod exige une clé Stripe de production (pk_live_), pas une clé de test (pk_test_)"];
  }
  return [];
}

module.exports = {
  stripeKeyProblems,
  nonProductionConfigProblems,
  assertNonProductionConfig,
  resolveAppVariant,
  variantConfigProblems,
  assertVariantConfig,
};
