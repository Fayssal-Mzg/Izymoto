import { Resend } from "resend";

// E-mail de confirmation d'une commande passée depuis l'appli Client, envoyé par le SERVEUR
// (Resend) : l'appli n'a pas accès à EmailJS (navigateur). Le texte reprend les données de la
// réservation créée par le serveur ; tout texte saisi est échappé.

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface ClientOrderEmailInput {
  to: string;
  clientName: string | null;
  reservationId: string;
  depart: string;
  arrivee: string;
  departureAt: Date;
  totalCents: number;
  deferredHold: boolean;
  note: string | null;
}

const euros = (cents: number): string => `${(cents / 100).toFixed(2).replace(".", ",")} €`;

export function buildClientOrderEmail(i: ClientOrderEmailInput): { subject: string; html: string } {
  const when = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  }).format(i.departureAt);
  const payment = i.deferredHold
    ? "Votre carte est enregistrée : une empreinte bancaire sera posée quelques jours avant le départ. Vous n'êtes pas débité à la commande."
    : "Une empreinte bancaire du montant de la course a été posée sur votre carte. Vous n'êtes débité qu'après la course.";
  const html = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><title>Confirmation de votre course</title></head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; background-color: #f9f9f9; margin: 0; padding: 20px;">
  <div style="max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 8px; overflow: hidden;">
    <div style="background-color: #0E2620; padding: 24px 20px; text-align: center;">
      <h1 style="margin: 0; color: #68D1BF; font-size: 22px;">Votre course est enregistrée</h1>
    </div>
    <div style="padding: 28px;">
      <p>Bonjour ${esc(i.clientName?.trim() || "")},</p>
      <p>Nous recherchons votre chauffeur. Vous serez prévenu dès qu'il aura accepté la course.</p>
      <div style="background: #f7f7f7; border-radius: 6px; padding: 14px 16px; margin: 16px 0;">
        <p style="margin: 0 0 6px 0;"><strong>Référence :</strong> ${esc(i.reservationId)}</p>
        <p style="margin: 0 0 6px 0;"><strong>Départ :</strong> ${esc(i.depart)}</p>
        <p style="margin: 0 0 6px 0;"><strong>Arrivée :</strong> ${esc(i.arrivee)}</p>
        <p style="margin: 0 0 6px 0;"><strong>Date :</strong> ${esc(when)}</p>
        <p style="margin: 0;"><strong>Prix ferme :</strong> ${esc(euros(i.totalCents))}</p>
        ${i.note ? `<p style="margin: 6px 0 0 0;"><strong>Votre note :</strong> ${esc(i.note)}</p>` : ""}
      </div>
      <p style="font-size: 14px; color: #555;">${esc(payment)}</p>
      <p style="font-size: 14px; color: #555;">Une question ? Écrivez à <a href="mailto:contact@izymoto.com">contact@izymoto.com</a> ou appelez le +33 6 49 50 25 25.</p>
      <p>À très vite,<br/>L'équipe IzyMoto</p>
    </div>
  </div>
</body></html>`;
  return { subject: `Votre course IzyMoto ${i.reservationId} est enregistrée`, html };
}

export async function sendClientOrderEmail(input: ClientOrderEmailInput) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY manquant");
  if (!input.to || !input.to.includes("@")) throw new Error("Adresse e-mail destinataire invalide");
  const { subject, html } = buildClientOrderEmail(input);
  const resend = new Resend(apiKey);
  const result = await resend.emails.send({
    from: "IzyMoto <contact@izymoto.com>",
    to: [input.to.trim()],
    subject,
    replyTo: "contact@izymoto.com",
    html,
  });
  // Resend (v4) renvoie l'erreur au lieu de la lever.
  if (result && (result as { error?: unknown }).error) throw new Error("Envoi Resend refusé");
}
