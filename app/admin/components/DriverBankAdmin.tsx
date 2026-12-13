"use client";

import { useCallback, useEffect, useState } from "react";
import { getAuth } from "firebase/auth";
import { AlertCircle, Eye, Loader2, Pencil } from "lucide-react";
import { driverBankApi, DriverApiClientError, type BankHistoryEntry } from "@/lib/firebase/drivers";
import { normalizeBic, normalizeHolder, validateIban } from "@/lib/drivers/iban";
import { reauthenticate, usesPasswordProvider } from "@/lib/auth/reauthenticate";

// Coordonnées bancaires côté admin : IBAN masqué par défaut ; l'affichage complet et la modification
// passent par des routes serveur qui les journalisent (lot « IBAN journalisé »).

const ACTIONS: Record<string, string> = {
  "driver.bank.update": "Modification",
  "admin.bank.read": "Consultation de l'IBAN complet",
  "driver.bank.notify_failed": "E-mail de notification non envoyé",
};

const input = "w-full px-3 py-2 border border-gray-300 rounded-md text-sm";

export default function DriverBankAdmin({ uid, storedIbanMasked, hasStoredIban, bic, accountHolder }: { uid: string; storedIbanMasked: string | null; hasStoredIban: boolean; bic: string; accountHolder: string }) {
  const [clear, setClear] = useState<{ iban: string; bic: string; accountHolder: string } | null>(null);
  const [history, setHistory] = useState<BankHistoryEntry[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [iban, setIban] = useState("");
  const [newBic, setNewBic] = useState("");
  const [holder, setHolder] = useState("");
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const user = getAuth().currentUser;
  const passwordUser = !!user && usesPasswordProvider(user);

  const loadHistory = useCallback(async () => {
    try {
      setHistory((await driverBankApi.getDriverBankHistory(uid)).entries);
    } catch {
      setHistory([]);
    }
  }, [uid]);
  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const reveal = async () => {
    setError(null);
    setBusy(true);
    try {
      setClear(await driverBankApi.getDriverBankAsAdmin(uid));
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Lecture impossible.");
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setError(null);
    const checked = validateIban(iban);
    if (!checked.ok) return setError(checked.code === "IBAN_COUNTRY_NOT_ALLOWED" ? "IBAN hors zone SEPA." : "IBAN invalide.");
    if (normalizeBic(newBic) === null) return setError("BIC invalide.");
    if (normalizeHolder(holder) === null) return setError("Titulaire invalide.");
    if (!reason.trim()) return setError("Le motif est obligatoire.");
    setBusy(true);
    try {
      let attempt = 0;
      for (;;) {
        try {
          const res = await driverBankApi.setDriverBankAsAdmin(uid, { iban, bic: newBic, accountHolder: holder, reason });
          setNotice(res.changed ? "Coordonnées modifiées ; le chauffeur est prévenu par e-mail." : "Aucun changement.");
          setEditing(false);
          setIban("");
          setNewBic("");
          setHolder("");
          setReason("");
          setPassword("");
          setNeedsPassword(false);
          setClear(null);
          loadHistory();
          return;
        } catch (err) {
          if (!(err instanceof DriverApiClientError) || err.code !== "RECENT_LOGIN_REQUIRED" || attempt > 0) throw err;
          if (passwordUser && !password) {
            setNeedsPassword(true);
            setError("Confirmez votre mot de passe administrateur.");
            return;
          }
          if (!user) throw err;
          await reauthenticate(user, password);
          attempt++;
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Échec de l'enregistrement.");
    } finally {
      setBusy(false);
    }
  };

  const lastUpdate = history?.find((e) => e.action === "driver.bank.update");
  const shared = lastUpdate?.details.ibanSharedWithOtherDriver === true;

  return (
    <div className="space-y-3">
      {notice && <p className="text-sm text-emerald-700">{notice}</p>}
      {shared && (
        <p className="flex items-start gap-2 text-sm text-orange-700 bg-orange-50 border border-orange-200 rounded-md p-2">
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
          Cet IBAN est aussi enregistré chez un autre chauffeur : à vérifier.
        </p>
      )}
      <div>
        <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Titulaire</div>
        <div className="text-sm text-gray-900">{(clear?.accountHolder ?? accountHolder) || "—"}</div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">IBAN</div>
        <div className="text-sm font-mono text-gray-900 break-words">
          {clear ? clear.iban || "—" : (storedIbanMasked ?? "—")}
        </div>
      </div>
      <div>
        <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">BIC</div>
        <div className="text-sm font-mono text-gray-900">{(clear?.bic ?? bic) || "—"}</div>
      </div>

      {!editing && (
        <div className="flex flex-wrap gap-2">
          {!clear && hasStoredIban && (
            <button type="button" onClick={reveal} disabled={busy} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 hover:border-amber-400 text-xs font-semibold rounded-md">
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Eye className="h-3 w-3" />}
              Afficher l'IBAN complet (consultation journalisée)
            </button>
          )}
          <button type="button" onClick={() => { setNotice(null); setEditing(true); }} className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 hover:border-amber-400 text-xs font-semibold rounded-md">
            <Pencil className="h-3 w-3" />
            Modifier
          </button>
        </div>
      )}

      {editing && (
        <div className="space-y-2">
          <input className={input} autoComplete="off" value={holder} onChange={(e) => setHolder(e.target.value)} placeholder="Titulaire du compte" />
          <input className={`${input} font-mono uppercase`} autoComplete="off" value={iban} onChange={(e) => setIban(e.target.value.toUpperCase())} placeholder="Nouvel IBAN" />
          <input className={`${input} font-mono uppercase`} autoComplete="off" value={newBic} onChange={(e) => setNewBic(e.target.value.toUpperCase())} placeholder="BIC (facultatif)" />
          <textarea className={input} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motif (obligatoire, conservé dans le journal)" />
          {needsPassword && passwordUser && (
            <input className={input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Mot de passe" />
          )}
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={save} disabled={busy} className="inline-flex items-center gap-2 px-3 py-1.5 bg-gray-900 text-white text-xs font-semibold rounded-md disabled:opacity-50">
              {busy && <Loader2 className="h-3 w-3 animate-spin" />}
              Enregistrer
            </button>
            <button type="button" onClick={() => { setEditing(false); setError(null); }} disabled={busy} className="px-3 py-1.5 text-xs border border-gray-300 rounded-md">
              Annuler
            </button>
          </div>
        </div>
      )}
      {!editing && error && <p className="text-sm text-red-600">{error}</p>}

      <div className="pt-2 border-t border-gray-100">
        <h3 className="text-xs font-semibold text-gray-700 mb-2">Historique bancaire</h3>
        {history === null ? (
          <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
        ) : history.length === 0 ? (
          <p className="text-xs text-gray-500">Aucune entrée.</p>
        ) : (
          <ul className="space-y-1.5">
            {history.map((e) => (
              <li key={e.id} className="text-xs text-gray-700">
                <span className="text-gray-500">{new Date(e.at).toLocaleString("fr-FR")}</span> · {ACTIONS[e.action] ?? e.action} ·{" "}
                {e.actorRole === "admin" ? "admin" : "chauffeur"}
                {e.action === "driver.bank.update" && (
                  <>
                    {" "}: <span className="font-mono">{e.details.from?.ibanMasked ?? "aucun"}</span> →{" "}
                    <span className="font-mono">{e.details.to?.ibanMasked}</span>
                    {e.details.reason ? ` · motif : ${e.details.reason}` : ""}
                    {e.details.ibanSharedWithOtherDriver ? " · IBAN partagé avec un autre chauffeur" : ""}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
