# Rapport — lot M3e : gains estimés du chauffeur (2026-12-13)

**Verdict : TERMINÉ — VALIDÉ AVEC RÉSERVES (appareil + questions d'argent ouvertes).**
Branche `lot/M3e-gains` (base b12b931 = fin de M3c), commits locaux non poussés : 1cfe101, 161468c, c5f5522, 9070c79 (implémentation), 665565b (tests QA), f2aea81 (aller-retour 1). Plan : `docs/plans/2026-12-13-lot-M3e-gains.md`.

## Livré
- Écran « Mes gains » (comptes `active` seulement, aucun lien profond) : Semaine / Mois, périodes passées, total estimé, sous-totaux « encaissés » / « en attente d'encaissement », liste des courses avec état, mention « Montants estimés… Le montant effectivement versé fait foi. »
- Montants = `driverShareCents` écrit par le serveur dans `driverRides` ; **jamais de recalcul de commission ni de repli sur `prix`** ; part non entière, négative ou > 1e9 centimes = « montant indisponible ».
- Paiements en **liste blanche** : `completed` compté si `captured` / `paid_wallet` ; `completed_by_driver` compté « en attente » si `authorized`, `card_saved`, `hold_in_progress`, `action_required`, `captured`, `paid_wallet` ; `failed` / `released` = « non comptée » ; tout autre cas = « Statut de paiement à vérifier — non comptée ».
- IBAN masqué (`FR76 •••• 0189` ; « •••• 1234 » si < 20 caractères ; « Non renseigné » si invalide), l'IBAN complet ne sort jamais de `subscribeDriverPayoutAccount` ; aucun moyen de le modifier, bouton vers « Aide ».
- Aucune écriture Firestore, aucune lecture des `bookings` complets.

## Vérifications
- **Rien hors `mobile/` et `docs/`** (diff vérifié par le chef), aucune dépendance, aucune règle ni route.
- Mobile : typecheck propre, **834 tests verts** (relancés par le chef ; 771 au départ). Racine : `npx tsc --noEmit` propre. Règle `driverRides` (isolation entre chauffeurs) déjà couverte par `tests/rules/isolation.test.ts:180-221`.
- Sécurité : VALIDÉ AVEC RÉSERVES (aucun constat critique/haut ; 2 basses corrigées). QA : VALIDÉ AVEC RÉSERVES (aucun bug ; 3 basses corrigées). Fuseaux Europe/Paris, Los Angeles, Kiritimati, changements d'heure testés.
- Mise à jour JavaScript seule (aucun module natif).

## À vérifier sur appareil (porte 2)
Scénario staging du README (120,00 € dont 80,00 encaissés et 40,00 en attente ; course en échec non comptée ; annulée et en cours absentes) ; parts = `driverShareCents` dans la console ; › désactivée sur la période en cours ; mention visible dans tous les états ; IBAN masqué, pas de champ ; compte `pending` sans accès ; `izymoto-chauffeur://gains` n'ouvre rien ; aucun IBAN dans Logcat / Metro ; mode avion ; TalkBack.

## Questions d'argent pour Fayssal (défauts provisoires appliqués)
1. Liste blanche des paiements (ci-dessus) : une course passée « completed » **par l'admin** sans capture (paiement encore `authorized`) apparaît « à vérifier », hors total. À valider.
2. Le site compte encore les courses `failed` / `released` (écart volontaire de l'appli).
3. Part non recalculée après supplément ou capture partielle (serveur, hors lot).
4. `prix` TTC ou HT ? Frais, pourboires, frais d'annulation ?
5. Date de rattachement (date de course) et fuseau (téléphone).

## Constats hors lot
- **MOYENNE (antérieur)** : `firestore.rules:135-143` laisse le chauffeur modifier `bank` (IBAN) directement, sans journal — contraire à D-023. Lot « IBAN journalisé » à faire **avant tout versement** (changement de règles : accord de Fayssal).
- Politique de confidentialité : « IBAN jamais sur nos serveurs » est inexact (`drivers/{uid}.bank`).
- Site : libellé « Cumul brut » trompeur, `stats.totalEarningsCents` jamais écrit, type `paymentStatus` de `lib/firebase/admin.ts:49` incomplet.
