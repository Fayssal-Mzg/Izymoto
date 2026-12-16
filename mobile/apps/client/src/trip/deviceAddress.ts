// Adresse de départ issue de la position de l'appareil. Le contrat n'offre pas de géocodage inverse : l'adresse
// est lue par le géocodeur du système (expo-location, sur l'appareil, sans clé ni appel à Izymoto). Elle n'est
// retenue que si elle porte un code postal à 5 chiffres (exigé par le devis) ; sinon le client saisit son départ.

export type DeviceAddressParts = {
  streetNumber?: string | null;
  street?: string | null;
  postalCode?: string | null;
  city?: string | null;
};

export function formatDeviceAddress(parts: DeviceAddressParts | null | undefined): string | null {
  if (!parts) return null;
  const postal = (parts.postalCode ?? "").trim();
  const city = (parts.city ?? "").trim();
  const street = [parts.streetNumber, parts.street].map((v) => (v ?? "").trim()).filter(Boolean).join(" ");
  if (!/^\d{5}$/.test(postal) || !city || !street) return null;
  return `${street}, ${postal} ${city}`;
}
