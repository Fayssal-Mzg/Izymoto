// Liens d'application Android (lot M1a). Servi en 200 application/json, sans redirection.
// ANDROID_SIGNING_CERT_SHA256 (non secret) : empreintes SHA-256 séparées par des virgules ;
// absente ou invalide, la réponse est un tableau vide (JSON valide, aucune appli associée).
export const dynamic = "force-dynamic";

const PACKAGE_NAME = "com.izymoto.chauffeur";
const FINGERPRINT_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

export function GET() {
  const fingerprints = (process.env.ANDROID_SIGNING_CERT_SHA256 ?? "")
    .split(",")
    .map((f) => f.trim().toUpperCase())
    .filter((f) => FINGERPRINT_RE.test(f));

  const body = fingerprints.length
    ? [
        {
          relation: ["delegate_permission/common.handle_all_urls"],
          target: { namespace: "android_app", package_name: PACKAGE_NAME, sha256_cert_fingerprints: fingerprints },
        },
      ]
    : [];

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
  });
}
