import { Body, Screen, Title } from "../src/ui";
import { AccountActions } from "../src/AccountActions";
import { useSession } from "../src/session";

export default function Profil() {
  const { session } = useSession();
  const email = session.status === "ready" ? session.user.email : null;
  return (
    <Screen>
      <Title>Mon profil</Title>
      <Body>{email ? `Connecté avec ${email}` : "Connecté"}</Body>
      <AccountActions />
    </Screen>
  );
}
