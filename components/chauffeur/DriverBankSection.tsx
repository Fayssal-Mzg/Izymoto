"use client";

import { useState } from "react";
import { getAuth } from "firebase/auth";
import { Loader2 } from "lucide-react";
import { driverBankApi, DriverApiClientError, type DriverBankInfo } from "@/lib/firebase/drivers";
import { maskIban, normalizeBic, normalizeHolder, validateIban } from "@/lib/drivers/iban";
import { reauthenticate, usesPasswordProvider } from "@/lib/auth/reauthenticate";

// Coordonnées bancaires du chauffeur : lecture masquée, modification par la route serveur (journalisée).
// Le formulaire n'est jamais prérempli ; une modification d'un IBAN existant exige une connexion récente.

const IBAN_ERRORS: Record<string, string> = {
  INVALID_IBAN: "IBAN invalide : vérifiez la saisie.",
  IBAN_COUNTRY_NOT_ALLOWED: "Seuls les IBAN de la zone SEPA sont acceptés.",
  INVALID_BIC: "BIC invalide.",
  INVALID_HOLDER: "Titulaire invalide (2 à 70 caractères, lettres et chiffres).",
  BANK_LOCKED: "Modification impossible avec le statut actuel de votre compte. Contactez Izymoto.",
  RATE_LIMITED: "Trop de modifications. Réessayez dans 24 heures ou contactez Izymoto.",
};

export default function DriverBankSection({ bank }: { bank: DriverBankInfo }) {
  const [shown, setShown] = useState({ ibanMasked: maskIban(bank.iban), bic: bank.bic, accountHolder: bank.accountHolder });
  const [editing, setEditing] = useState(false);
  const [iban, setIban] = useState("");
  const [bic, setBic] = useState("");
  const [holder, setHolder] = useState("");
  const [password, setPassword] = useState("");
  const [needsReauth, setNeedsReauth] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const user = getAuth().currentUser;
  const passwordUser = !!user && usesPasswordProvider(user);

  const reset = () => {
    setEditing(false);
    setIban("");
    setBic("");
    setHolder("");
    setPassword("");
    setNeedsReauth(false);
    setError(null);
  };

  const submit = async () => {
    setError(null);
    const checked = validateIban(iban);
    if (!checked.ok) return setError(IBAN_ERRORS[checked.code]);
    if (normalizeBic(bic) === null) return setError(IBAN_ERRORS.INVALID_BIC);
    if (normalizeHolder(holder) === null) return setError(IBAN_ERRORS.INVALID_HOLDER);
    setBusy(true);
    try {
      let attempt = 0;
      for (;;) {
        try {
          const res = await driverBankApi.setDriverBank({ iban, bic, accountHolder: holder });
          setShown({ ibanMasked: res.bank.ibanMasked, bic: res.bank.bic, accountHolder: res.bank.accountHolder });
          setNotice(
            !res.changed
              ? "Aucun changement : ces coordonnées étaient déjà enregistrées."
              : res.notified === false
                ? "Coordonnées enregistrées (l'e-mail de confirmation n'a pas pu être envoyé)."
                : "Coordonnées enregistrées. Un e-mail de confirmation vous a été envoyé."
          );
          reset();
          return;
        } catch (err) {
          if (!(err instanceof DriverApiClientError) || err.code !== "RECENT_LOGIN_REQUIRED" || attempt > 0) throw err;
          // Reconnexion demandée : mot de passe ou fenêtre Google / Apple, puis un seul nouvel essai.
          if (passwordUser && !password) {
            setNeedsReauth(true);
            setError("Pour votre sécurité, confirmez votre mot de passe.");
            return;
          }
          if (!user) throw err;
          await reauthenticate(user, password);
          attempt++;
        }
      }
    } catch (err) {
      const code = err instanceof DriverApiClientError ? err.code : undefined;
      if (code === "RECENT_LOGIN_REQUIRED") setNeedsReauth(true);
      setError((code && IBAN_ERRORS[code]) || (err instanceof Error ? err.message : "Échec de l'enregistrement."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {notice && <p className="text-sm text-emerald-700">{notice}</p>}
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
        <div>
          <dt className="text-xs uppercase tracking-wider text-slate-500 mb-1">IBAN</dt>
          <dd className="font-mono text-slate-900">{shown.ibanMasked ?? "Non renseigné"}</dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wider text-slate-500 mb-1">Titulaire du compte</dt>
          <dd className="text-slate-900">{shown.accountHolder || "—"}</dd>
        </div>
      </dl>

      {!editing ? (
        <button
          type="button"
          onClick={() => {
            setNotice(null);
            setEditing(true);
          }}
          className="px-4 py-2 text-sm font-semibold border border-slate-300 rounded-md hover:border-amber-400"
        >
          {shown.ibanMasked ? "Modifier mes coordonnées bancaires" : "Renseigner mes coordonnées bancaires"}
        </button>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">
            Saisissez les nouvelles coordonnées complètes. Chaque modification est enregistrée et un e-mail de confirmation vous est envoyé.
          </p>
          <input
            type="text"
            autoComplete="off"
            value={holder}
            onChange={(e) => setHolder(e.target.value)}
            placeholder="Titulaire du compte"
            className="profile-input"
          />
          <input
            type="text"
            autoComplete="off"
            value={iban}
            onChange={(e) => setIban(e.target.value.toUpperCase())}
            placeholder="IBAN (FR76 ...)"
            className="profile-input uppercase font-mono"
          />
          <input
            type="text"
            autoComplete="off"
            value={bic}
            onChange={(e) => setBic(e.target.value.toUpperCase())}
            placeholder="BIC (facultatif)"
            className="profile-input uppercase font-mono"
          />
          {needsReauth && passwordUser && (
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Mot de passe"
              className="profile-input"
            />
          )}
          {needsReauth && !passwordUser && (
            <p className="text-xs text-slate-500">Une fenêtre de reconnexion s'ouvrira à la validation.</p>
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={submit}
              disabled={busy}
              className="inline-flex items-center gap-2 px-4 py-2 bg-slate-900 text-white text-sm font-semibold rounded-md disabled:opacity-50"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              Enregistrer les coordonnées
            </button>
            <button type="button" onClick={reset} disabled={busy} className="px-4 py-2 text-sm border border-slate-300 rounded-md">
              Annuler
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
