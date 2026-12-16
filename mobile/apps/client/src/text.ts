// Textes libres saisis par le client (commentaire de note, nom de lieu) : nettoyage silencieux des caractères de
// contrôle (sauf tabulation et retours à la ligne), de l'inversion bidi et des moitiés de paires de substitution
// isolées ; coupe à N unités sans jamais laisser une demi-paire (un émoji coupé donnerait un JSON refusé).

const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

export const cleanText = (s: string): string => s.replace(UNSAFE, "");

/** Au plus `max` unités UTF-16 (la limite du serveur), en reculant d'une unité plutôt que de couper un caractère en deux. */
export function clipText(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
