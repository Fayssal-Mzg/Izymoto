import { Resend } from "resend";

// E-mail de notification envoyé au chauffeur après un changement de ses coordonnées bancaires
// (lot « IBAN journalisé »). Il ne contient JAMAIS l'IBAN complet : seulement les 4 derniers caractères.

export interface BankChangedEmailInput {
  to: string;
  firstName?: string;
  at: Date;
  by: "driver" | "admin";
  ibanLastFour: string; // « •••• 0189 »
  country: string; // « FR »
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function sendBankChangedEmail(input: BankChangedEmailInput) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) throw new Error("RESEND_API_KEY manquant");
  const when = input.at.toLocaleString("fr-FR", { timeZone: "Europe/Paris", dateStyle: "full", timeStyle: "short" });
  const who = input.by === "admin" ? "par l'équipe Izymoto" : "par vous";
  const name = escapeHtml(input.firstName?.trim() || "Bonjour");

  const html = `<!DOCTYPE html>
<html lang="fr">
<head><meta charset="utf-8"><title>Vos coordonnées bancaires ont été modifiées</title></head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; background-color: #f9f9f9; margin: 0; padding: 20px;">
  <div style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 8px; overflow: hidden;">
    <div style="background-color: #0b1620; padding: 24px 20px; text-align: center;">
      <h1 style="margin: 0; color: #ffffff; font-size: 22px;">Coordonnées bancaires modifiées</h1>
    </div>
    <div style="padding: 28px;">
      <p style="margin: 0 0 16px 0;">${name},</p>
      <p style="margin: 0 0 16px 0;">
        Les coordonnées bancaires de votre compte chauffeur IzyMoto ont été modifiées ${who}, le ${escapeHtml(when)}.
      </p>
      <div style="background-color: #f7f7f7; border-radius: 6px; padding: 14px 16px; margin: 16px 0;">
        <p style="margin: 0; font-size: 13px; color: #666;">Nouvel IBAN : ${escapeHtml(input.ibanLastFour)} (${escapeHtml(input.country)})</p>
      </div>
      <p style="margin: 0; font-size: 14px; color: #555;">
        Si vous n'êtes pas à l'origine de cette modification, contactez-nous immédiatement :
        contact@izymoto.com ou +33 6 49 50 25 25.
      </p>
    </div>
  </div>
</body>
</html>`;

  const result = await new Resend(apiKey).emails.send({
    from: "IzyMoto <contact@izymoto.com>",
    to: [input.to.trim()],
    subject: "Vos coordonnées bancaires IzyMoto ont été modifiées",
    replyTo: "contact@izymoto.com",
    html,
  });
  if (result.error) throw new Error("Resend : envoi refusé");
  return result;
}
