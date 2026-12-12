# Rapport — Lot M3b « Position du chauffeur pendant la course et suivi client »

Date : 2026-12-12 · Mode autonome (D-023) · Classement : SENSIBLE
Branche : `lot/M3b-position` (base `integration/M3-base` 03ab20c ; lot M3 fusionné en 5237d0d) · Commits locaux, non poussés.

## Commits
- Serveur, règles, site : M3b-1 à M3b-3 ; 6867f08 (format tâche planifiée) ; 3e1b506 (QA hostile) ; f5a294b (corrections tour 1) ; 92d8fea (fenêtre de partage `trackingOpensAt`, tour 2).
- 5237d0d fusion du lot M3 (base de la partie appli).
- 6e61924 script ponctuel `scripts/backfill-tracking-opens-at.mjs` (choix de Fayssal).
- Appli : ebd630e (M3b-4) ; 3ffdafb (QA hostile) ; eec4f02 (corrections tour 1).

## Livré
- **Données** : `rideLocations/{bookingId}`, un document par course, dernière position seulement (`driverId`, `lat`, `lng`, `heading`, `speed`, `accuracy`, `ts` serveur). Itinéraire en cache sur la course (`trackingRoute`, `trackingRouteLock`), `trackingOpensAt` (départ − 60 min) écrit à l'acceptation.
- **Effacement serveur** dans la transaction de chaque transition (terminer, libérer, statut et suppression admin, `refreshRidePool` — donc aussi les transitions du webhook Stripe, sans le modifier), suppression de compte, purge quotidienne.
- **Route** `POST /api/rides/tracking-route` : client de la course ou admin, clé `GOOGLE_ROUTES_API_KEY` côté serveur seulement, cache par phase, recalcul seulement si déviation > 150 m mesurée par le serveur, ≤ 1/min, ≤ 20 par course (compteur conservé si changement de chauffeur), position de moins de 2 min, fenêtre ouverte ; 503 propre sans clé.
- **Page client** « Suivre ma course » (`app/profil/courses/[id]`) : marqueur interpolé et orienté, polyligne, heure d'arrivée locale, estimation approximative sans itinéraire, position ancienne grisée.
- **Appli** : partage par `expo-location` + `expo-task-manager` avec service de premier plan Android, sans `ACCESS_BACKGROUND_LOCATION` ni autorisation iOS « Toujours » (vérifié dans les sources) ; écran d'information, bandeau (non partagée, imprécise, notifications refusées) ; arrêt sur fin, libération, suspension, déconnexion, suppression de compte ; cadence ~4 s, signe de vie 30 s à l'arrêt.

## Modifications des règles Firestore (non déployées)
Nouveau bloc `rideLocations/{bookingId}` uniquement :
- `get` (pas de liste) : client de la course, statut `assigned` / `in_progress`, fenêtre ouverte (`leadOk`), position du chauffeur actuellement assigné ; ou admin.
- `create`, `update` : chauffeur validé et assigné, course suivie, fenêtre ouverte, liste blanche de champs et bornes, `ts == request.time`, ≥ 2 s entre deux écritures.
- `delete` : admin seulement.
- `leadOk()` : `in_progress` ; sinon `trackingOpensAt` (Timestamp) ; sinon `reservationDate` Timestamp − 60 min ; sinon ouvert.
Aucune autre règle modifiée. Relues par `securite-reviewer` (3 tours), testées sur l'émulateur.

## Vérifications
- Racine : `tsc` OK ; suite émulateur complète **1217 tests verts / 32 fichiers** (lancée par le chef sur le dernier commit).
- `mobile` : typecheck OK ; **672 tests verts** (vérifié par le chef).
- Manifeste Android généré : `ACCESS_BACKGROUND_LOCATION` retiré, `FOREGROUND_SERVICE_LOCATION` présent (test de configuration ajouté).
- Dépendances ajoutées (autorisées par D-023) : `expo-location` ~58.0.24, `expo-task-manager` ~58.0.15 (+ `unimodules-app-loader` 58.0.2, transitif).

## Relectures
- Serveur/règles/site : sécurité 3 tours (réserves levées, dont fenêtre imposée par le serveur via `trackingOpensAt`) ; QA : 2 moyens corrigés (contournement de cadence, itinéraire conservé après suppression de compte).
- Appli : sécurité VALIDÉ AVEC RÉSERVES, QA VALIDÉ AVEC RÉSERVES → corrigés en eec4f02 (cadence à la confirmation d'écriture, refus sans coupure si la course est suivie, écriture hors ligne, verrou à la déconnexion, textes, bandeaux, relecture après permission).
- Constats faibles acceptés : cas théorique d'effacement de `trackingOpensAt` à la réacceptation ; pas de test d'heure de Paris sans fuseau à l'acceptation ; appli plus stricte que la règle pour les courses héritées à date en texte ; changement de date par l'admin sans recalcul de la fenêtre.

## À vérifier sur appareil (Android, staging)
Acceptation → notification permanente → position ~4 s ; écran verrouillé 10 min ; arrêt 2 min (≤ 1 écriture / 30 s) ; appli tuée puis rouverte ; suspension en cours de course ; permission refusée (course possible) ; course à l'avance (rien avant 60 min) ; page « Suivre ma course » côté client (marqueur fluide, heure d'arrivée).

## Points pour Fayssal
- Porte 2 après test Android sur staging et prévisualisation du site.
- API Routes + `GOOGLE_ROUTES_API_KEY` (staging, production, budget) ; sans elle, suivi sans tracé.
- Nouvelle compilation native ; `aapt dump permissions` sur l'APK.
- Déploiement des règles puis `scripts/backfill-tracking-opens-at.mjs` (staging puis production).
- Politique de confidentialité et CGU chauffeurs : finalité, conservation (fin de course, 24 h max), adresse envoyée à Google, position possible au domicile dans les 60 min avant le départ. Déclarations Play et Apple.
- Ne pas commiter `mobile/apps/chauffeur/package.json` / `mobile/package-lock.json` modifiés dans le dépôt principal (installation partagée).

## Verdict du chef : TERMINÉ (VALIDÉ AVEC RÉSERVES — tests sur appareil, clé Routes, déclarations stores et textes juridiques)
