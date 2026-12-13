import { useRouter } from "expo-router";
import { requiredProgress } from "@izymoto/shared";
import { Body, Button, Chip, Screen, Title } from "../src/ui";
import { AccountActions } from "../src/AccountActions";
import { useDriverDocuments } from "../src/hooks";
import { useSession } from "../src/session";

// Compte chauffeur en attente de validation (ou refusé / suspendu) : aucun accès aux courses.
// En attente : accès à « Mes documents » (lot M3c), seul écran d'action de ce compte.
export default function Attente() {
  const { session, refresh } = useSession();
  const router = useRouter();
  const gate = session.status === "ready" ? session.gate : null;
  const pending = gate?.kind === "pending";
  const uid = session.status === "ready" ? session.user.uid : "";
  const documents = useDriverDocuments(uid, pending && uid !== "");
  const progress = requiredProgress(documents.documents);
  return (
    <Screen>
      <Title>{pending ? "Votre dossier est en cours de validation" : "Votre compte n'est pas actif"}</Title>
      <Body>
        {pending
          ? "Notre équipe vérifie vos informations. Vous recevrez un e-mail dès que votre compte sera validé ; vous pourrez alors accéder aux courses."
          : "Votre compte chauffeur n'est pas actif pour le moment. Contactez-nous à contact@izymoto.com pour en savoir plus."}
      </Body>
      {pending ? (
        <>
          {documents.loading ? null : <Chip label={progress.text} tone={progress.received === progress.total ? "success" : "warning"} />}
          <Button label="Compléter mes documents" onPress={() => router.push("/documents")} />
        </>
      ) : null}
      <Button label="Actualiser" variant="secondary" onPress={() => void refresh()} />
      <AccountActions />
    </Screen>
  );
}
