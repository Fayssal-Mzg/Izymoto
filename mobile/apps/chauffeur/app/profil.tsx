import { useRouter } from "expo-router";
import { canManageDocuments } from "@izymoto/shared";
import { Body, Button, Screen, Title } from "../src/ui";
import { AccountActions } from "../src/AccountActions";
import { useSession } from "../src/session";

export default function Profil() {
  const { session } = useSession();
  const router = useRouter();
  const email = session.status === "ready" ? session.user.email : null;
  const canOpenDocuments = session.status === "ready" && canManageDocuments(session.gate.kind);
  return (
    <Screen>
      <Title>Mon profil</Title>
      <Body>{email ? `Connecté avec ${email}` : "Connecté"}</Body>
      {canOpenDocuments ? <Button label="Mes documents" variant="secondary" onPress={() => router.push("/documents")} /> : null}
      <AccountActions />
    </Screen>
  );
}
