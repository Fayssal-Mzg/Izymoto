// Nettoyage silencieux des textes libres du client (commentaire de note, nom de lieu) : caractères de contrôle
// (sauf tabulation et retours à la ligne), inversion bidi et moitiés de paires de substitution isolées sont retirés.
const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

export const cleanText = (s: string): string => s.replace(UNSAFE, "");
