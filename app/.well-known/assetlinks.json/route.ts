// Liens d'application Android (lot M1a). Servi en 200 application/json, sans redirection.
// ANDROID_SIGNING_CERT_SHA256 (non secret) : empreintes SHA-256 séparées par des virgules ;
// absente ou invalide, la réponse est un tableau vide (JSON valide, aucune appli associée).
export const dynamic = "force-dynamic";

// Appli Client (lot M4e, D-033) : liens /t/{jeton}. ANDROID_CLIENT_SIGNING_CERT_SHA256 (non secret, même format)
// ; seul le paquet de l'environnement courant est listé (production : com.izymoto.client, sinon staging) ;
// absente ou invalide, aucune entrée Client.
const PACKAGE_NAME = "com.izymoto.chauffeur";
const clientPackages = () => (process.env.VERCEL_ENV === "production" ? ["com.izymoto.client"] : ["com.izymoto.client.staging"]);
const FINGERPRINT_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

function fingerprintsOf(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((f) => f.trim().toUpperCase())
    .filter((f) => FINGERPRINT_RE.test(f));
}

const statement = (packageName: string, fingerprints: string[]) => ({
  relation: ["delegate_permission/common.handle_all_urls"],
  target: { namespace: "android_app", package_name: packageName, sha256_cert_fingerprints: fingerprints },
});

export function GET() {
  const driver = fingerprintsOf("ANDROID_SIGNING_CERT_SHA256");
  const client = fingerprintsOf("ANDROID_CLIENT_SIGNING_CERT_SHA256");
  const body = [
    ...(driver.length ? [statement(PACKAGE_NAME, driver)] : []),
    ...(client.length ? clientPackages().map((p) => statement(p, client)) : []),
  ];

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
  });
}
