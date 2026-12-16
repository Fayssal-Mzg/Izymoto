// Reçu d'une course (M4f, D-032 : un reçu, jamais une facture). Lecteur strict de `GET /api/client/rides/{id}/receipt`
// et texte de partage. Les données viennent du serveur (montant TTC, moyen de paiement, mentions) ; rien n'est calculé ici.

import { ClientApiError } from "../api/errors";
import { formatCents } from "../trip/format";
import { formatRideDate } from "./history";
import { badResponse, centsOrNull, clipText, isRideId, isoOrNull, recOf } from "./ride";

export interface Receipt {
  rideId: string;
  reservationId: string;
  kind: "ride" | "cancellation_fee";
  date: string | null;
  depart: string;
  arrivee: string;
  amountCents: number;
  paymentMethod: { kind: "card" | "wallet" | "company" | "unknown"; brand: string | null; last4: string | null };
  driverFirstName: string | null;
  issuer: { name: string; address: string; email: string };
}

const METHOD_KINDS = ["card", "wallet", "company", "unknown"] as const;
const BRANDS: Record<string, string> = {
  visa: "Visa", mastercard: "Mastercard", amex: "American Express", cartes_bancaires: "Carte Bancaire", discover: "Discover", diners: "Diners Club", jcb: "JCB", unionpay: "UnionPay",
};

export function parseReceipt(raw: unknown): Receipt {
  const r = recOf(raw);
  const rideId = typeof r.rideId === "string" ? r.rideId : "";
  const amountCents = centsOrNull(r.amountCents);
  if (!isRideId(rideId) || amountCents === null || amountCents <= 0 || (r.kind !== "ride" && r.kind !== "cancellation_fee")) return badResponse();
  const pm = r.paymentMethod && typeof r.paymentMethod === "object" && !Array.isArray(r.paymentMethod) ? (r.paymentMethod as Record<string, unknown>) : {};
  const kind = METHOD_KINDS.find((k) => k === pm.kind) ?? "unknown";
  const brand = typeof pm.brand === "string" && /^[a-z_]{2,20}$/.test(pm.brand) ? pm.brand : null;
  const last4 = typeof pm.last4 === "string" && /^\d{4}$/.test(pm.last4) ? pm.last4 : null;
  const issuer = r.issuer && typeof r.issuer === "object" && !Array.isArray(r.issuer) ? (r.issuer as Record<string, unknown>) : {};
  const first = typeof r.driverFirstName === "string" && r.driverFirstName.trim() ? r.driverFirstName.trim().slice(0, 60) : null;
  return {
    rideId,
    reservationId: clipText(r.reservationId, 60),
    kind: r.kind,
    date: isoOrNull(r.date),
    depart: clipText(r.depart, 300),
    arrivee: clipText(r.arrivee, 300),
    amountCents,
    paymentMethod: { kind, brand, last4 },
    driverFirstName: first,
    issuer: { name: clipText(issuer.name, 80), address: clipText(issuer.address, 200), email: clipText(issuer.email, 120) },
  };
}

/** « Visa •••• 4242 », « Carte bancaire », « Portefeuille Izymoto », « Votre entreprise ». */
export function paymentMethodLabel(m: Receipt["paymentMethod"]): string {
  switch (m.kind) {
    case "card": {
      const name = m.brand ? (BRANDS[m.brand] ?? "Carte bancaire") : "Carte bancaire";
      return m.last4 ? `${name} •••• ${m.last4}` : name;
    }
    case "wallet":
      return "Portefeuille Izymoto";
    case "company":
      return "Payé par votre entreprise";
    default:
      return "Non précisé";
  }
}

export const receiptTitle = (r: Pick<Receipt, "kind">): string => (r.kind === "ride" ? "Reçu de course" : "Reçu de frais d'annulation");

/** Texte partagé (messagerie, e-mail) : lisible tel quel, sans lien ni identifiant de compte. */
export function receiptText(r: Receipt): string {
  const lines = [
    `${receiptTitle(r)} Izymoto`,
    `Course ${r.reservationId || r.rideId.slice(0, 8)}`,
    r.date ? formatRideDate(r.date) : null,
    r.depart ? `Départ : ${r.depart}` : null,
    r.arrivee ? `Arrivée : ${r.arrivee}` : null,
    `Montant TTC : ${formatCents(r.amountCents)}`,
    `Paiement : ${paymentMethodLabel(r.paymentMethod)}`,
    "",
    [r.issuer.name, r.issuer.address, r.issuer.email].filter(Boolean).join(" · "),
    "Ce reçu n'est pas une facture.",
  ];
  return lines.filter((l): l is string => l !== null).join("\n");
}

export const receiptErrorMessage = (e: unknown): string | null =>
  e instanceof ClientApiError && e.code === "receipt_unavailable" && e.message && e.message.length <= 200 ? e.message : null;
