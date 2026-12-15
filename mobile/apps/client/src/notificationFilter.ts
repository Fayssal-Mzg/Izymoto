// Fonction pure (testée) : `isVerify` reconnaît la notification de vérification d'appareil (`isPushVerify` de shared).
// Le serveur n'envoie aucun uid aujourd'hui (lib/push/send.ts) : sans uid, la notification n'est pas bloquée sur ce critère.
export function shouldDisplayNotification(account: string | null, data: unknown, isVerify: (data: unknown) => boolean): boolean {
  if (account === null) return false;
  if (isVerify(data)) return false;
  if (typeof data === "object" && data !== null) {
    const { uid, recipientUid } = data as { uid?: unknown; recipientUid?: unknown };
    for (const recipient of [uid, recipientUid]) {
      if (recipient !== undefined && recipient !== account) return false;
    }
  }
  return true;
}

