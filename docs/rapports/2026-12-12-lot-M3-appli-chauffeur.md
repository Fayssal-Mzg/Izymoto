# Rapport — Lot M3 « MVP appli Chauffeur »

Date : 2026-12-12 · Mode autonome (D-023) · Classement : SENSIBLE
Branche : `lot/M3-appli-chauffeur` (base `integration/M3-base` 03ab20c = main + #11 + #13 + #14) · Commits locaux, non poussés.

## Commits
- 97d5e74 logique partagée (courses, itinéraire, masquage, vérification d'appareil) + garde-fou de configuration
- 402b0fa écrans (service, offres, course, mes courses, aide) + notifications
- e5f09fc `seed-staging` : amorce `ridePool` et `driverRides` (logique du serveur, garde staging intacte)
- a6f5a12 QA : tests hostiles + contrat appli/serveur des routes chauffeur
- 2df564f corrections relecture sécurité et QA (tour 1)

## Périmètre livré
Interrupteur en service via `/api/driver/availability` ; offres `ridePool` en temps réel (liste, masquage local) ; détail de course et actions Accepter / Démarrer / Terminer / Libérer par `/api/rides/*` avec confirmation ; mes courses (en cours avec `tel:`, historique `driverRides`) ; itinéraire Waze / Google Maps ; notifications (réenregistrement, 202 + `push_verify` lié au compte) ; aide ; garde-fou preview/development ≠ production (URL analysée, sous-domaines, canal de mise à jour) ; aucune écriture Firestore par l'appli ; aucune nouvelle dépendance ; aucune modification de règles, routes, Stripe, middleware ni auth.

## Vérifications
- `mobile` : typecheck OK ; 15 fichiers, **522 tests verts** (vérifié par le chef après correction).
- Racine : `tsc` OK ; suite émulateur **976 tests verts** (QA, avant le tour de corrections, qui ne touche pas au serveur).
- `expo export` iOS + Android : bundles compilés. `expo-doctor` : 19/20 (écarts de versions mineurs hérités des `node_modules` du dépôt principal).

## Relecture sécurité : VALIDÉ AVEC RÉSERVES → réserves corrigées (2df564f)
MOYEN garde de configuration contournable (mise à jour à distance, URL avec port/point final) → corrigé (URL analysée, `*.izymoto.com`, `Updates.channel`). FAIBLES corrigés : course en cours exige `driverId == uid` ; attente `push_verify` liée au compte et effacée au changement d'utilisateur ; clés locales effacées à la déconnexion et à la suppression ; `Object.hasOwn` ; masquage ignoré avant chargement.
Réserve restante : seule la **signature des mises à jour `expo-updates`** (reportée par D-020 n° 5) protège complètement contre une mise à jour à distance publiée avec les mauvaises variables → décision de Fayssal.

## QA : VALIDÉ AVEC RÉSERVES → bugs corrigés (2df564f)
Demi-substituts UTF-16 (plantage itinéraire), garde trop littérale, `in` sur le prototype, « Invalid Date » : corrigés, tests `it.fails` repassés en `it`.

## Critères à vérifier sur appareil (Android, staging)
Interrupteur ; offres reçues en < 5 s ; deux téléphones acceptent la même course (un seul gagne, message clair) ; notifications appli fermée / arrière-plan / premier plan ; 202 avec changement de compte sur le même téléphone ; ouverture Waze et Google Maps ; suspension par l'admin pendant que l'appli est ouverte (retour « Votre compte » en < 10 s).

## Points pour Fayssal
- Porte 2 après test Android sur staging.
- Avancer ou non la signature des mises à jour avant la première APK `preview` distribuée.
- Supprimer `C:\Users\Fayss\Desktop\Projet Web\Izymoto\Izymoto\.claude\.m3-export-tmp`.
- `seed-staging` exige Node ≥ 22.18.

## Verdict du chef : TERMINÉ (VALIDÉ AVEC RÉSERVES — tests sur appareil et signature des mises à jour)
