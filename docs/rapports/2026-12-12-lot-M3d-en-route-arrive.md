# Rapport — Lot M3d « En route » et « Arrivé au point de départ »

Date : 2026-12-12 · Mode autonome (D-023) · Classement : SENSIBLE
Branche : `lot/M3d-en-route` (depuis `lot/M3b-position` 6e61924, M3b final fusionné en 29838f9) · Commits locaux, non poussés. Contient M3 + M3b + M3d.

## Commits
6d9c685 serveur (M3d-1) · 535c0b4 site et admin (M3d-2) · 29838f9 fusion M3b · e063d6e appli (M3d-3) · 7918571 QA hostile · 2a3914b corrections tour 1 · d8c285c outillage Vitest (un seul processus) + test d'invitation stabilisé · 702933c corrections relecture finale.

## Livré
- Pas de nouveau statut : dates serveur `driverEnRouteAt`, `driverArrivedAt` ; `POST /api/rides/en_route` et `/api/rides/arrived` (route générique existante). Chauffeur assigné et actif, course `assigned`, « En route » impossible après « Arrivé », les deux refusés plus de 3 h avant le départ (`TOO_EARLY`) ; appel répété = 200 sans écriture, sans audit, sans notification ; « Libérer » remet les dates à `null`.
- Notifications client (push, appli client en M4) `ride_en_route` / `ride_arrived`, textes fixes, invités exclus.
- `EN_ROUTE_OPENS_TRACKING = false` (décision de Fayssal attendue) ; non modifiable en production.
- Site : page de suivi (phrase selon l'étape, plus jamais « Suivi terminé » tant que la course est suivie, « Le suivi démarrera vers HH:MM »), profil, admin (sous-libellé, chronologie), site chauffeur (En route → Arrivé → Démarrer).
- Appli : boutons et confirmations, pastille d'étape, une seule confirmation à la fois.
- Correctif d'un défaut M3b (page de suivi avant l'ouverture du partage) et d'un défaut latent de toutes les actions de course (notification possible issue d'une tentative de transaction abandonnée).

## Règles et zones protégées
**Aucune modification** de `firestore.rules`, `storage.rules`, webhook Stripe, routes de paiement, middleware, authentification (diff vide vérifié par le chef).

## Vérifications
- Racine : `tsc` OK ; suite complète **1292 tests verts / 35 fichiers** (lancée par le chef sur 702933c).
- `mobile` : typecheck OK ; **680 tests verts**.
- Outillage : Vitest passe en un seul processus (fin du plantage « Channel closed » sous charge) ; suite complète ~4 min.

## Relectures
- Sécurité : M3d-1/2 VALIDÉ AVEC RÉSERVES → corrigé (Arrivé limité à 3 h, configuration figée, page de suivi qui réessaie) ; relecture finale (corrections + appli) VALIDÉ AVEC RÉSERVES → 3 points faibles corrigés (702933c).
- QA : VALIDÉ (31 tests hostiles : concurrence, formats de date, bornes 180 min, libération, fenêtre de suivi).
- Non corrigé, noté : boucle libérer/réaccepter qui renotifie le client (antérieure à M3d) ; route d'acceptation d'invitation qui peut répondre 5xx au lieu de 409 sous forte concurrence (effet unique respecté).

## À vérifier
- Prévisualisation : page de suivi aux différentes étapes, profil, admin (chronologie), site chauffeur.
- Android (staging) : Accepter → En route → Arrivé → Démarrer → Terminer ; étape conservée après redémarrage ; « Trop tôt » sur une course dans plus de 3 h ; double appui.

## Points pour Fayssal
- « En route » ouvre-t-il le partage avant les 60 min ? (défaut non).
- « Démarrer » sans contrôle d'horaire (recommandé : laisser ainsi).
- Porte 2 après prévisualisation et test Android.

## Verdict du chef : TERMINÉ (VALIDÉ AVEC RÉSERVES — tests navigateur et appareil)
