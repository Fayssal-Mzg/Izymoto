import type { Metadata } from "next";
import { publicShareView } from "@/lib/client/share";
import AutoRefresh from "./AutoRefresh";

// Page publique de suivi d'un trajet partagé (lot M4a). Sans connexion, jamais indexée.
// Contenu : moto (modèle, couleur), plaque, prénom du chauffeur, étape, heure d'arrivée.
// Jamais : nom ou téléphone du client, adresses exactes. Lien mort dès la fin de la course.

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Suivi de trajet — Izymoto",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

const hhmm = (iso: string) =>
  new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)).replace(":", " h ");

export default async function SharedRidePage({ params }: { params: { token: string } }) {
  const view = await publicShareView(params.token);
  return (
    <main style={{ minHeight: "100vh", background: "#0E2620", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, fontFamily: "system-ui, sans-serif" }}>
      <section style={{ maxWidth: 420, width: "100%", background: "#163830", borderRadius: 16, padding: 24 }}>
        <p style={{ margin: 0, color: "#68D1BF", fontWeight: 700 }}>Izymoto</p>
        {view ? (
          <>
            <AutoRefresh />
            <h1 style={{ fontSize: 22, margin: "8px 0 16px" }}>{view.stepLabel}</h1>
            {view.driverFirstName && <p style={{ margin: "0 0 8px" }}>Chauffeur : <strong>{view.driverFirstName}</strong></p>}
            {view.moto && (
              <p style={{ margin: "0 0 8px" }}>
                Moto : <strong>{[view.moto.brand, view.moto.model].filter(Boolean).join(" ")}</strong>
                {view.moto.color ? ` (${view.moto.color})` : ""}
              </p>
            )}
            {view.moto?.plate && <p style={{ margin: "0 0 8px" }}>Plaque : <strong>{view.moto.plate}</strong></p>}
            {view.etaAt && (
              <p style={{ margin: "0 0 8px" }}>
                Arrivée estimée : <strong>{hhmm(view.etaAt)}</strong>{view.etaApproximate ? " (approximative)" : ""}
              </p>
            )}
            <p style={{ margin: "16px 0 0", fontSize: 12, color: "#9fb8b1" }}>Ce lien cesse de fonctionner à la fin de la course.</p>
          </>
        ) : (
          <>
            <h1 style={{ fontSize: 22, margin: "8px 0 16px" }}>Lien indisponible</h1>
            <p style={{ margin: 0 }}>Ce lien de suivi n&apos;est plus actif ou n&apos;existe pas.</p>
          </>
        )}
      </section>
    </main>
  );
}
