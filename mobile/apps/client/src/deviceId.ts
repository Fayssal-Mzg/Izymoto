import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";

// Identifiant d'installation (aléatoire, sans lien avec le compte ni le matériel) envoyé au serveur pour le plafond
// d'envois de SMS par appareil. Recréé après une réinstallation : le plafond « par appareil » est donc une barrière
// de confort ; les vraies protections sont l'attestation de l'appli par Firebase (Play Integrity / reCAPTCHA) et
// les plafonds par numéro et par compte.
const KEY = "izymoto.client.install.id";
const RE = /^[A-Za-z0-9_-]{16,64}$/;

export async function getInstallId(): Promise<string> {
  const stored = await AsyncStorage.getItem(KEY).catch(() => null);
  if (stored && RE.test(stored)) return stored;
  const bytes = Crypto.getRandomBytes(16);
  const id = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  await AsyncStorage.setItem(KEY, id).catch(() => undefined);
  return id;
}
