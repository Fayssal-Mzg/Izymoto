// Valide un paramètre `redirectTo` : seul un chemin interne du site est accepté
// (anti redirection ouverte). Renvoie pathname + search + hash, ou null.
const FORBIDDEN = /[\\\u0000- \u007f-\u009f]/;

export function safeInternalPath(
  value: unknown,
  origin: string = typeof window !== "undefined"
    ? window.location.origin
    : "http://localhost",
): string | null {
  if (typeof value !== "string" || value === "") return null;
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (FORBIDDEN.test(value)) return null;

  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return null;
  }
  if (url.origin !== new URL(origin).origin) return null;

  // Un décodage ne doit pas faire apparaître un `\`, un contrôle ou un `//` initial.
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (FORBIDDEN.test(decoded) || decoded.startsWith("//")) return null;

  return url.pathname + url.search + url.hash;
}
