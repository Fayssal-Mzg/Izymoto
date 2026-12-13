# Lot M3f — Notifications d'annulation et rappel avant départ (appli Chauffeur)

Date : 2026-12-13 · Porte 1 : D-023 (feuille de route `docs/plans/2026-12-12-appli-chauffeur-feuille-de-route.md` l. 29-30 : « Course annulée » au chauffeur assigné ; rappel avant une course à l'avance, solution à cadrer) · **SENSIBLE** (chemins d'annulation, `refreshRidePool` appelé par le webhook)
Base : `lot/M3e-gains` (3ad2828).
- Serveur : branche `lot/M3f-notifications`, `dev-fullstack` (M3f-1 à M3f-3).
- Appli : branche `lot/M3f-appli` (même base), `mobile-expo` (M3f-4 à M3f-7) ; fusionnée ensuite dans `lot/M3f-notifications`.
Puis `securite-reviewer` + `qa-tests`.
**Aucune modification des règles, index, dépendances, du webhook Stripe, du tunnel de paiement, du middleware, de l'auth, de `vercel.json`, de `app.config.ts`. Pas de compilation native.** Sinon : arrêt et question.

## 0. Arbitrages (décidés seul, à valider — § 10)
- Périmètre strict D-023 : (1) « Course annulée » au chauffeur assigné ; (2) rappel avant départ. Le reste (compte validé/suspendu, documents validés, changement de date, préférences, son, canal dédié, résumé du matin) n'est pas fait.
- Rappel = **notification locale programmée** (expo-notifications déjà installé) : les tâches Vercel sont quotidiennes, inutilisables pour H−60.
- Annulation détectée **sans toucher au webhook** : fonctions admin de `lib/rides/actions.ts` + `refreshRidePoolSafe` (déjà appelé par le webhook).
- Anti-doublon : clé unique `ride_cancelled:{bookingId}:{driverUid}` dans `pushEvents`.

## 1. Existant réutilisé
- `lib/push/send.ts` `sendPush` (ne lève jamais, lots de 100, `DeviceNotRegistered` → jeton retiré), `lib/push/receipts.ts`, `lib/push/events.ts` (`claimEvent`/`releaseEvent`, `safeId`, `shortDateTime`, `notifyRideStatus` comme modèle ; règle : aucun nom, téléphone, e-mail, adresse exacte, note).
- Jetons : `app/api/push/register|unregister|verify`, collections serveur seules (`firestore.rules:321`, `tests/rules/push.test.ts`).
- Appli : `mobile/packages/shared/src/push.ts` (canal `default`, enregistrement), `_layout.tsx` (toucher → `pathFromNotificationData`), liste blanche `deepLinks.ts:75-80`, `session.tsx:104-142` (déconnexion).

## 2. Chemins d'annulation d'une course assignée
| Chemin | Couvert |
| --- | --- |
| `adminSetBookingStatus` → `cancelled` (`actions.ts:197-239`) | M3f-2 |
| `adminDeleteBooking` (`actions.ts:241-265`) | M3f-2 |
| « Annuler le hold » → webhook `payment_intent.canceled` → `refreshRidePoolSafe` | M3f-3, webhook non modifié |
| Annulation client / changement de date | n'existent pas |
| Paiement échoué sur course assignée ; admin repasse une course assignée en `pending`/`confirmed` | non (Q3, Q4) |

## 3. Contenu (écran verrouillé)
Libellés fixes + date/heure (Europe/Paris) seulement ; `data = { type, bookingId }`. Jamais : nom, téléphone, e-mail, adresse, notes, motif d'annulation, montant, statut de paiement, zones (Q5).
| Type | Titre | Corps | Toucher |
| --- | --- | --- | --- |
| `ride_cancelled` (serveur) | « Course annulée » | « Votre course du 12 nov. 14 h 30 a été annulée. » (sinon « Une de vos courses a été annulée. ») | `/mes-courses` |
| `ride_reminder` (local) | « Course dans 60 min » | « Départ prévu à 14 h 30. Ouvrez Izymoto Chauffeur pour l'itinéraire. » | `/course/{id}` |

## 4. Serveur (`dev-fullstack`)
- **M3f-1** : `lib/rides/cancellation.ts` (sans import Firestore) `driverCancellationOf(before, after)` → uid si `before.driverId` chaîne non vide, `before.status ∈ {assigned, in_progress}`, et `after` absent ou `after.status === "cancelled"` ; sinon `null`. `lib/push/events.ts` : `driverMessage`, `notifyDriverRideCancelled(bookingId, driverUid, booking)` (`safeId` ; uid anonymisé ignoré ; `claimEvent` → `sendPush([uid], "chauffeur", …)` → `releaseEvent` si `failedEntirely` ; ne lève jamais).
- **M3f-2** : `adminSetBookingStatus` / `adminDeleteBooking` : calcul dans la transaction (`committed` remis à `null` à chaque tentative), envoi après la transaction ; réponses inchangées.
- **M3f-3** : `refreshRidePool` lit, dans la transaction et avant toute écriture, `driverRides/{after.driverId}/rides/{bookingId}` ; son `status` sert d'état « avant » ; renvoie `{ cancelledDriverUid, booking }`. `refreshRidePoolSafe` notifie dans son `try/catch` via `await import("@/lib/push/events")` (évite le cycle) ; signature publique inchangée. `reconcileRidePool` (tâche quotidienne) n'envoie rien. Rapport : la notification ajoute au plus ~3 s au traitement du webhook, sans pouvoir le faire échouer.
- Ne bougent pas : `app/api/webhooks/**`, `cancel-payment`, `finalize-*`, `lib/payments/**`, `lib/wallet/**`, middleware, `lib/auth/**`, règles, index, `vercel.json`.

## 5. Règles : aucune modification.

## 6. Appli (`mobile-expo`)
- **M3f-4** `pathFromNotificationData` : `ride_cancelled` + id valide → `/mes-courses` ; `ride_reminder` + id valide → `/course/{id}` ; sinon `/`. `parseDeepLink` inchangé ; aucun toucher ne déclenche d'action.
- **M3f-5** `packages/shared/src/reminders.ts` : `REMINDER_LEAD_MINUTES = 60` ; `planReminders(rides, now)` (statut `assigned`, id valide, date lisible y compris ISO texte, `fireAt > now + 1 min`, ≤ 20) → `{ identifier: "ride_reminder:{id}", bookingId, fireAt }` ; `reminderContent` (heure de Paris, libellés fixes ; construit à partir de `bookingId` et `reservationDate` seulement) ; `diffReminders(planned, scheduled)` (ne touche que le préfixe `ride_reminder:`).
- **M3f-6** `_layout.tsx` : synchronisation à chaque changement de `subscribeActiveRides`, au retour au premier plan, à l'octroi de la permission (`scheduleNotificationAsync` trigger DATE, `channelId: "default"` ; `cancelScheduledNotificationAsync`) ; rien sans permission ; annulation de tous les `ride_reminder:*` à la déconnexion, déconnexion forcée et compte non `active` ; `ride_cancelled` reçu au premier plan → annule le rappel de la course. Texte de `notifications.tsx` : « nouvelles courses, annulations et rappels avant vos courses ».
- **M3f-7** README.
- Risques résiduels : rappel déjà programmé si annulation appli fermée (la notif « Course annulée » arrive avant ; l'écran affiche « Cette course n'est plus disponible ») ; Android sans `SCHEDULE_EXACT_ALARM` : décalage de quelques minutes (Q2).

## 7. Tests
- Serveur (émulateur, Expo simulé comme `tests/api/push.test.ts:82-95`) : matrice `driverCancellationOf` ; admin « Annulée » sur `assigned` → 1 envoi au jeton chauffeur, `data` exacte, aucune donnée passager (valeurs témoins injectées, absentes du JSON envoyé) ; `awaiting_driver` / `completed` → rien ; suppression `assigned` → 1 envoi ; webhook `payment_intent.canceled` → 1 envoi, rejeu → 0, admin puis webhook → 1 au total ; Expo injoignable → réponses inchangées, clé libérée ; `DeviceNotRegistered` → jeton retiré ; `EXPO_ACCESS_TOKEN` absent en production → rien, sans exception ; `reconcileRidePool` → rien ; non-régression sans modifier les tests existants (nouveau fichier pour le webhook).
- Appli : routage (`ride_cancelled`, `ride_reminder`, ids hostiles, type inconnu, `push_verify`) ; `planReminders` (H−60, < 61 min, `in_progress`, dates illisibles/ISO, borne 20, aucune donnée passager dans titre/corps/data, `data` = `type` + `bookingId`, fuseaux, 25/10/2026) ; `diffReminders` (préfixe, idempotence) ; annulation des rappels à la déconnexion / suspension.

## 8. Critères d'acceptation
1. `npm test` racine (émulateur), vitest mobile, `tsc` verts ; `expo-doctor` sans nouvel échec.
2. Diff vide sur les fichiers du § 4 « Ne bougent pas », `app.config.ts`, `package.json` et verrous.
3. Staging : annulation admin d'une course assignée → « Course annulée » sans nom/adresse/téléphone, toucher → « Mes courses » (course « Annulée »).
4. « Annuler le hold » → une seule notification malgré un rejeu Stripe.
5. Course annulée au pool → aucune notification.
6. Course acceptée à ~70 min → rappel vers H−60 ; toucher → la course, aucune action.
7. Course annulée appli ouverte → pas de rappel ; après déconnexion → aucun rappel.
8. Une seule clé `ride_cancelled:{course}:{chauffeur}` par annulation.
9. Expo en panne → annulation admin et webhook réussissent.
10. Mise à jour JavaScript seule.

## 9. Classement : SENSIBLE (`lib/rides/actions.ts`, `lib/rides/pool.ts`). Pas de compilation native.

## 10. Questions pour Fayssal
1. Rappel local à H−60 (défaut) ; un seul rappel ; ou résumé du matin / rappel la veille ?
2. Décalage Android de quelques minutes accepté (sinon permission « alarmes exactes » = compilation + justification Play) ?
3. Admin qui repasse une course assignée en `pending`/`confirmed` : le chauffeur perd l'accès sans être prévenu — notifier, ou interdire ces boutons ?
4. Paiement échoué sur une course assignée : prévenir le chauffeur ?
5. Contenu : date/heure seulement (défaut) ou aussi les zones ?
6. Hors D-023 : notifications compte validé/suspendu, documents validés (exigent des routes admin serveur), préférences.
