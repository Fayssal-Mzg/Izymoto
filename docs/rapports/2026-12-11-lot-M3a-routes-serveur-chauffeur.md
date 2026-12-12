# Rapport — lot M3a « routes serveur chauffeur »

Date : 2026-12-11 · Branche : `lot/M3a-serveur-chauffeur` (PR #14, brouillon) · Classement : SENSIBLE · Cadrage : `docs/plans/2026-12-09-lot-M3a-routes-serveur-chauffeur.md` (D-021)

## Verdicts
- `dev-fullstack` : VALIDÉ AVEC RÉSERVES (implémentation + 1 aller-retour).
- `qa-tests` : VALIDÉ AVEC RÉSERVES — 3 bugs trouvés (QA-1 élevé : deux dépôts simultanés du même document → fichier du gagnant supprimé ; QA-2/QA-3 : 500 au lieu de 400), tous corrigés.
- `securite-reviewer` : VALIDÉ AVEC RÉSERVES après correctifs — aucun constat critique ni haut. Corrigés : course PUT/finalisation (octets vérifiés = octets écrits), métadonnées client non reprises (plus de jeton de téléchargement possible), plafond 20 URL de dépôt/h, en-têtes de l'URL de lecture, garde du script de révocation, uid admin.
- Chef : correctif final (uid avec tiret accepté pour les comptes seedés, motif `__x__` refusé) ; `npx tsc --noEmit` 0 ; `tests/api/driver-routes*.test.ts` 69/69 ; suite complète 897 verts chez l'implémenteur avant ce correctif.

## Livré
- Routes : `POST /api/driver/availability`, `POST /api/driver/documents/upload-url`, `POST /api/driver/documents/finalize`, `DELETE /api/driver/documents`, `GET /api/driver/documents/{kind}`, `GET /api/admin/drivers/{uid}/documents/{kind}` (journalisée).
- Dépôt par URL signée V4 (5 min) puis finalisation serveur : octets magiques, type détecté, verrou `DOC_LOCKED` pour un chauffeur actif, audit idempotent, écriture sans écrasement (`ifGenerationMatch: 0`).
- Règles : `availability`, `documents`, `uploadUrlQuota` hors écriture client (`firestore.rules`) ; `drivers/` entièrement fermé aux clients dans `storage.rules`, admin compris (décision du 2026-12-11).
- Web chauffeur, inscription, `useDriver` et admin passés sur les routes ; présence d'un document testée sur `path`.
- `scripts/revoke-driver-document-tokens.mjs` (simulation par défaut, `--apply`), jamais exécuté sur un vrai projet.

## Réserves
- PUT signé, rejet GCS d'un mauvais type/taille et `ifGenerationMatch: 0` non vérifiables sur l'émulateur : **à valider sur staging / prévisualisation**.
- Plafond par compte seulement : plusieurs comptes multiplient le volume déposé (lot anti-abus) ; la règle de cycle de vie du bucket est indispensable.
- `scripts/seed-staging.mjs` écrit encore des `url` (sans effet, à nettoyer).

## Actions de Fayssal (ordre de déploiement)
1. Bucket de production : existence, `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` dans Vercel, CORS (PUT depuis izymoto.com et les prévisualisations, en-têtes `Content-Type`, `x-goog-content-length-range`), cycle de vie `driverUploads/` à 1 jour.
2. Tester la prévisualisation (critère 8) : en service / hors service, dépôt d'une photo de 8 Mo et d'un PDF, refus « Contactez Izymoto… » pour un actif, ouverture d'un document par l'admin.
3. Fusion → déploiement Vercel → `firestore.rules` + `storage.rules` aussitôt après → script de révocation (staging puis production).
4. Ne plus ouvrir les documents chauffeur depuis la console Firebase.

## Hors périmètre relevé
- IBAN (`bank`) modifiable par un chauffeur actif sans journal ni revalidation : à traiter avant les versements Stripe Connect.
- Actions admin (valider, suspendre) toujours en écritures client sans audit.
- Ports d'émulateurs en dur (`tests/setup-env.ts`) : deux lots ne peuvent pas lancer `npm test` en même temps.
