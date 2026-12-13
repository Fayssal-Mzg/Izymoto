# Rapport — lot M3f : notifications d'annulation et rappel avant départ (2026-12-13)

**Verdict : TERMINÉ — VALIDÉ AVEC RÉSERVES (appareil / staging).**
Branche `lot/M3f-notifications` (base 3ad2828 = fin de M3e), commits locaux non poussés : 9812d0f, 1a06071, c38b2dc (serveur), fusion 6e2ebdb de `lot/M3f-appli` (3a72058, 998a002, 02d2439, 1577c21), b701d55 (tests QA), 3154955 (aller-retour serveur), 46bdb02 + 209f8ad (aller-retour appli). Plan : `docs/plans/2026-12-13-lot-M3f-notifications.md`.

## Livré
- **« Course annulée »** au chauffeur assigné (`assigned` ou `in_progress`) quand l'admin annule ou supprime la course, ou quand l'empreinte est annulée (webhook `payment_intent.canceled` via `refreshRidePoolSafe` — **fichier du webhook non modifié**). Une seule notification par (course, chauffeur) : clé `ride_cancelled:{course}:{chauffeur}` dans `pushEvents`. Rien pour une course au pool, terminée, ou un uid pseudonymisé.
- Notification bornée à 4 s au total dans `refreshRidePoolSafe` (n'empêche ni ne retarde durablement le remboursement hybride) ; au dépassement, la clé reste (absence de notification préférée au doublon). `refreshRidePool` ne renvoie plus que `{ cancelledDriverUid, reservationDate }`.
- **Rappel local** programmé sur le téléphone 60 min avant le départ (courses `assigned`), construit uniquement à partir de `bookingId` et `reservationDate` ; annulé à la déconnexion (normale ou forcée), si le compte n'est plus actif, si la lecture des courses est refusée, et quand un autre compte se connecte.
- Toucher : « Course annulée » → « Mes courses » ; rappel → la course ; aucun toucher ne déclenche d'action. Liste blanche stricte.
- Textes : libellés fixes + date/heure de Paris ; `data = { type, bookingId }` ; aucune donnée passager, ni zone, ni motif, ni montant.

## Vérifications
- Diff vide (vérifié par le chef) : webhook, `cancel-payment`, `finalize-*`, `lib/payments`, `lib/wallet`, `lib/auth`, middleware, règles, index, `vercel.json`, `app.config.ts`, `package.json` et verrous. Aucune dépendance, aucune permission, aucune compilation native supplémentaire.
- Suite racine complète (émulateur, lancée par le chef) : **1340 tests verts / 37 fichiers** ; `tsc` propre. Mobile : **861 tests verts** ; typecheck propre.
- Sécurité : VALIDÉ AVEC RÉSERVES (1 moyenne corrigée : borne de 4 s ; 2 basses appli corrigées). QA : VALIDÉ AVEC RÉSERVES, aucun bug (réattribution, concurrence admin/webhook, course en cours, bascule de compte testées).

## À vérifier sur appareil / staging (porte 2)
1. Annulation admin d'une course assignée : « Course annulée … » sur écran verrouillé sans donnée passager ; toucher → « Mes courses » (« Annulée ») ; une seule clé `pushEvents`.
2. « Annuler le hold » avec rejeu Stripe : une seule notification ; délai ajouté au webhook.
3. Course acceptée à ~70 min : rappel vers H−60 (décalage Android possible) ; toucher → la course, sans action.
4. Déconnexion, suspension, changement de compte : plus aucun rappel (`getAllScheduledNotificationsAsync`).
5. Format réel du déclencheur renvoyé par iOS / Android (reprogrammation d'un rappel décalé).
6. **Livraison** : dans le prochain build preview (variante staging) — pas d'`eas update` (décision de Fayssal).

## Limites connues (documentées, non corrigées)
- État « avant » du webhook tiré de `driverRides` : course assignée sans entrée d'historique, ou modifiée par la console, non notifiée à l'annulation par webhook (l'annulation admin, elle, fonctionne toujours).
- Clé sans expiration : annuler, rétablir puis réannuler = une seule notification.
- Rappel déjà programmé si la course est annulée appli fermée (la notification « Course annulée » arrive avant ; l'écran affiche « Cette course n'est plus disponible »).
- Déconnexion forcée : le jeton du compte précédent n'est pas désinscrit (défaut antérieur, déjà vrai pour « Nouvelle course ») → lot dédié.

## Questions pour Fayssal
1. Un seul rappel à H−60 (défaut) ? 2. Décalage Android accepté (sinon « alarmes exactes » = compilation + justification Play) ? 3. Admin qui repasse une course assignée en `pending`/`confirmed` : notifier ou interdire ? 4. Paiement échoué sur course assignée : prévenir le chauffeur ? 5. Zones dans les textes ? 6. Notifications compte validé/suspendu, documents validés (routes admin à créer) ?
