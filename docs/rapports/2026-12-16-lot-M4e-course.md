# Lot M4e — Attente et course (2026-12-16)

**Branche** : `lot/M4e-course` (64a7714 → 79e40d0 QA → 6d5402d aller-retour 1 → 0f56f02 aller-retour 2), fusionnée dans `lot/M4-client`.
**Classement** : SENSIBLE (position, données perso, argent). Décisions : D-033, D-036, D-038 (validée), D-039 (provisoire).

## Livré
- Écran course unique (recherche → chauffeur trouvé → en route → arrivé → en course → terminée / annulée), carte avec la moto en direct et l'heure d'arrivée, carte chauffeur (prénom, photo ou initiales, moto, plaque, note « 10+ »), Appeler (si numéro E.164 fourni), Annuler (frais affichés puis confirmés), Partager le trajet.
- Toucher d'une notification → la course ; reprise au lancement ; liens universels `/t/{jeton}` (assetlinks / apple-app-site-association) et vue publique `/t/{jeton}/vue`.
- D-038 : annulation automatique sans frais faute de chauffeur (10 min ou heure prévue), empreinte libérée, client prévenu, course expirée refusée à l'acceptation, tâche `/api/cron/expire-rides`.

## Vérifications
- Sécurité : VALIDÉ AVEC RÉSERVES, contre-relecture de l'aller-retour 1 : VALIDÉ AVEC RÉSERVES (points bas traités à l'aller-retour 2). QA : VALIDÉ AVEC RÉSERVES (72 tests appli + 28 serveur hostiles ; 8 défauts corrigés).
- Lot : suite mobile 1432/1432 (Chauffeur inclus), 606 tests serveur ciblés dont suites Chauffeur (rides, push, mobile-contract-m3), `tsc` OK. Suite complète après fusion : voir commit.

## Réserves
- Rien n'a tourné sur appareil (carte, appel, partage, notifications à froid, liens universels).
- Tâche d'expiration quotidienne en Vercel Hobby (D-039).

## À faire par Fayssal
- Vercel Preview : `ANDROID_CLIENT_SIGNING_CERT_SHA256` (EAS → Credentials, SHA-256 de la clé de signature de l'appli Client), `APPLE_TEAM_ID`, `NEXT_PUBLIC_SITE_URL` (hôte de la prévisualisation), `CRON_SECRET`.
- Au passage à Vercel Pro : tâche `expire-rides` toutes les 5 min (`vercel.json`).
