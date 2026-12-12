# Feuille de route — appli Chauffeur (M3 à M3f)

Date : 2026-12-12 · Statut : **validée par Fayssal (porte 1 pour chaque lot ci-dessous, D-023)** · Référence détaillée M3 : `docs/plans/2026-12-09-lot-M3-appli-chauffeur.md` (D-020) · Serveur : M3a (D-021), 2.5 (D-022).

Base de travail : branche locale `integration/M3-base` (main + #11 M1b + #13 lot 2.5 + #14 M3a). Chaque lot sur `lot/M3x-…` empilé sur le précédent ; rebase après les fusions.

## M3 — MVP (SENSIBLE : statut de course, coordonnées du client)
- **Inclus** : interrupteur en ligne / hors ligne (route M3a `/api/driver/availability`) ; offres en temps réel en liste (`ridePool`, sans données personnelles) ; détail d'une offre, Accepter (confirmation) / Masquer (local) ; mes courses (en cours, à venir, historique `driverRides`) ; Démarrer / Terminer / Libérer (motif) via `/api/rides/*` ; bouton Itinéraire Waze / Google Maps (départ puis arrivée) ; écoute temps réel de la fiche (suspension prise en compte) ; notifications : réenregistrement au lancement / premier plan / changement de jeton, gestion `push_verify` (route `/api/push/verify` seulement après un 202), « nouvelle course » → détail ; Aide (appel, e-mail Izymoto) ; garde-fou `preview` ≠ production ; amorce de `ridePool` dans `scripts/seed-staging.mjs` (staging uniquement).
- **Serveur** : rien à créer.
- **Hors M3** : documents (→ M3c), position (→ M3b).
- **Critères** : critères 1 à 8 et 10, 12 à 14 du cadrage M3 (hors documents et signature) ; `push_verify` traité ; aucune écriture Firestore directe par l'appli (tout par routes) ; tests Vitest `mobile/` + suites racine vertes.

## M3b — Position pendant la course (SENSIBLE : données de localisation)
- Envoi toutes les 3 à 5 s avec filtre de distance, de l'acceptation à la fin ; dernière position seulement ; collection dédiée, règles : écriture par le chauffeur assigné pendant `assigned`/`in_progress`, lecture par le client de la course (et admin) ; arrêt et effacement à la fin ou à la libération.
- Suivi côté client sur le site (page de la réservation) : marqueur interpolé avec cap ; itinéraire calculé une fois à l'acceptation, recalculé en cas de déviation ; heure d'arrivée locale.
- Information et consentement dans l'appli (textes de permission, écran d'explication) ; démarrage au premier plan avec service de premier plan (Android) et indicateur (iOS) ; autorisation « toujours » évitée si possible.
- Librairies : `expo-location`, `expo-task-manager`.

## M3d — En route / arrivé (SENSIBLE : nouveaux états de course)
- Étapes « en route vers le client » et « arrivé » entre l'acceptation et le démarrage, côté serveur (actions, transitions, audit), règles, site chauffeur et admin, notifications client (D-017 : `on_the_way` attendait M3b).

## M3c — Documents et profil (SENSIBLE : pièces d'identité)
- Écran des documents (reçu / manquant / validé), photo, galerie ou PDF via les routes M3a, refus de remplacement pour un actif ; profil en lecture, moto et coordonnées modifiables (IBAN non modifiable).
- Librairies : `expo-image-picker`, `expo-image-manipulator`, `expo-document-picker`.

## M3e — Gains estimés (LÉGER)
- Récapitulatif par jour / semaine depuis `driverRides` (`driverShareCents`), libellé « gains estimés ».

## M3f — Notifications d'annulation et de rappel (SENSIBLE : serveur)
- « Course annulée » au chauffeur assigné ; rappel avant une course à l'avance (contrainte : tâches planifiées Vercel quotidiennes, solution à cadrer).

## Hors périmètre
Carte des offres et des chauffeurs autour du client, calage sur la route, notation, incitations, historique des paiements (Stripe Connect), expiration des documents.
