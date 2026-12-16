import Constants from "expo-constants";
import { Platform } from "react-native";
import { mapMode, type MapMode } from "./mapSupport";

// Carte disponible sur cet appareil ? (booléen `extra.mapsAndroidKeyConfigured` posé au build, jamais la clé.)
const extra = Constants.expoConfig?.extra as { mapsAndroidKeyConfigured?: boolean } | undefined;

export const currentMapMode = (): MapMode => mapMode({ os: Platform.OS, androidKeyConfigured: extra?.mapsAndroidKeyConfigured === true });
