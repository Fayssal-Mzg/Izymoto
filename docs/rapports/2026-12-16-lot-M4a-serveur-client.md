# Lot M4a — Serveur de l'appli Client (2026-12-16)

**Branche** : `lot/M4a-serveur` (d029b76 … 2644af2 QA → 436578f aller-retour 1 → 5278d01 aller-retour 2), fusionnée dans `lot/M4-client`.
**Classement** : SENSIBLE (argent, données personnelles, rôles). Décisions : D-025, D-028, D-036 (provisoire). Contrat : `docs/api/client-v1.md`.

## Livré
- Routes `/api/client/*` : config, adresses (autocomplétion, détails, géocodage inverse), devis, commande et finalisation, courses, annulation (frais D-028), partage, note, lieux enregistrés ; `/api/admin/settings/pricing` ; `/api/rides/no-show` ; page publique `/t/{jeton}`.
- Prix toujours recalculé par le serveur ; adresses et coordonnées fournies par le serveur ; empreinte Stripe manuelle ; finalisation idempotente, aussi par le webhook.
- Remboursement entreprise, client absent prouvé, plafonds Google global et par compte, clé live refusée hors production, journal des tarifs avant/après.

## Vérifications
- QA : VALIDÉ AVEC RÉSERVES (166 tests hostiles, 12 bugs, tous corrigés). Sécurité : BLOQUANT (2 critiques, 1 haute), puis VALIDÉ AVEC RÉSERVES après l'aller-retour 1 ; les BASSES restantes corrigées à l'aller-retour 2.
- Lot seul : 1778/1780 tests serveur (2 tests instables connus, verts seuls), `tsc` OK, suite mobile 1145/1145.
- Fusion : le contrôle du numéro vérifié est unifié sur `lib/phone/verification.ts` (lot SMS).

## Réserves
- Présence du chauffeur prouvée par la position que déclare son téléphone (D-036).
- Compteur Google global sur un seul document par jour (à répartir si le trafic monte) ; caches Google par instance.
- Test « 60 requêtes par minute » instable à cheval sur deux minutes.
- L'appli doit passer aux références de lieu (adaptation en cours sur `lot/M4-client`).

## À faire par Fayssal
- Vercel Preview : `GOOGLE_MAPS_SERVER_API_KEY`, `NEXT_PUBLIC_SITE_URL`, `STRIPE_EPHEMERAL_KEY_API_VERSION` ; Geocoding API activée sur la clé serveur.
- Console Firestore staging : durée de vie sur `clientRateLimits.expiresAt`, `clientMapsUsage.expiresAt`, `clientPlaces.expiresAt`, `clientQuotes.expiresAt`.
- Règles Firestore staging (bloc `ratings`) : `npx firebase deploy --only firestore:rules --project izymoto-staging-1dec9`.
