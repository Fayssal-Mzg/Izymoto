import { apiBaseUrlRaw, getFirebaseAuth } from "@izymoto/shared";
import { createClientApi } from "./client";
import { endpoints } from "./endpoints";

// Instance unique de l'appli : jeton Firebase du compte connecté, base EXPO_PUBLIC_API_BASE_URL.
export const clientApi = endpoints(
  createClientApi({
    baseUrl: apiBaseUrlRaw,
    getToken: async () => {
      const user = getFirebaseAuth().currentUser;
      if (!user) throw new Error("Aucun compte connecté.");
      return user.getIdToken();
    },
  })
);
