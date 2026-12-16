import { Body, Screen, Title } from "../ui";

// Écran pas encore réalisé : aucun lien vers le site (le site n'est pas une solution de repli de l'appli).
export function ComingSoon({ title }: { title: string }) {
  return (
    <Screen>
      <Title>{title}</Title>
      <Body>Bientôt disponible.</Body>
    </Screen>
  );
}
