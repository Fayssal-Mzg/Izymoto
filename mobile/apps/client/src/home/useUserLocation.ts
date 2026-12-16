import { useCallback, useEffect, useState } from "react";
import * as Location from "expo-location";
import { nextLocationStep, type LocationStep } from "./locationFlow";
import type { Coordinates } from "./shortcuts";

// Position du client au premier plan. Ne demande jamais la permission d'elle-même : la demande système passe
// par l'écran d'explication (`/permission-position`). La position n'est pas conservée par l'appli ; elle part au serveur Izymoto
// seulement pour la recherche (`near` de l'autocomplétion) et l'adresse de départ (géocodage inverse, départ du devis).
export function useUserLocation(): { step: LocationStep | "loading"; position: Coordinates | null; refresh: () => Promise<void> } {
  const [step, setStep] = useState<LocationStep | "loading">("loading");
  const [position, setPosition] = useState<Coordinates | null>(null);

  const refresh = useCallback(async () => {
    try {
      const permission = await Location.getForegroundPermissionsAsync();
      const next = nextLocationStep(permission);
      setStep(next);
      if (next !== "ready") {
        setPosition(null);
        return;
      }
      const fix = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setPosition({ latitude: fix.coords.latitude, longitude: fix.coords.longitude });
    } catch (error) {
      console.warn("Position indisponible", error);
      setPosition(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { step, position, refresh };
}
