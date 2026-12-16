// Commande en attente de finalisation (M4d) : seul l'identifiant de commande est stocké (aucun secret de paiement,
// aucun montant). Clé propre au compte ; effacée à la déconnexion et à la suppression du compte (session.tsx).

import { PENDING_ORDER_KEY } from "../constants";
import { isOrderId } from "./checkout";

export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * `isCurrent` : le compte est-il toujours celui qui a lancé la commande ? Une réponse tardive après une déconnexion
 * ou un changement de compte n'écrit alors rien (l'identifiant ne doit jamais survivre au compte).
 */
export function createPendingOrderStore(store: KeyValueStore, uid: string, isCurrent: () => boolean = () => true) {
  const key = PENDING_ORDER_KEY + uid;
  return {
    async read(): Promise<string | null> {
      const value = await store.getItem(key);
      return isOrderId(value) ? value : null;
    },
    async save(orderId: string): Promise<void> {
      if (!isOrderId(orderId) || !isCurrent()) return;
      await store.setItem(key, orderId);
    },
    async clear(): Promise<void> {
      await store.removeItem(key);
    },
  };
}
