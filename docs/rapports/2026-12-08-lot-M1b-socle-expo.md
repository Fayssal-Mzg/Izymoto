# Rapport — lot M1b « socle mobile Expo et appli Chauffeur minimale »

Date : 2026-12-08 · Branche : `lot/M1b-socle-expo` (empilée sur `lot/M1a-connexion-apple`) · Classement : SENSIBLE (authentification) · Cadrage : `docs/plans/2026-12-08-lot-M1-socle-mobile.md` (D-018)

## Verdicts
- `mobile-expo` : VALIDÉ AVEC RÉSERVES (2 passes ; la 2e applique la relecture sécurité et la QA).
- `securite-reviewer` : VALIDÉ AVEC RÉSERVES — aucune fuite de données d'un autre compte, aucune écriture Firestore depuis l'appli, nonce Apple correct, aucun secret, liens profonds filtrés.
- `qa-tests` : VALIDÉ AVEC RÉSERVES — environ 360 tests ajoutés (liens hostiles, rôles × statuts, client API, cohérence iOS/Android/AASA) ; un bug trouvé (corps d'erreur `null`), corrigé.
- Sorties finales : types `mobile/` 0 erreur (tests compris) ; Vitest `mobile/` 8 fichiers / 400 tests verts ; `expo-doctor` 20/20 ; `tsc` racine 0 ; suite racine 794 verts (avant la 2e passe) et `well-known.test.ts` 8 verts (après).

## Livré
- `mobile/` autonome (espaces de travail npm) : `apps/chauffeur` (Expo Router, `com.izymoto.chauffeur`, schéma `izymoto-chauffeur`), `packages/shared` (Firebase JS, connexion e-mail/Google/Apple, client API Bearer, notifications, liens profonds, garde chauffeur).
- Écrans : connexion, compte non chauffeur, attente / compte inactif, accueil, profil (déconnexion, suppression), explication des notifications, détail de course (bientôt).
- EAS : `eas.json` (development, preview APK, production), `owner: izymoto`, canaux `expo-updates` ; garde de configuration en production (`https://izymoto.com` exigé).
- Durcissements : `allowBackup: false`, notifications masquées hors session, HTTP local refusé en compilation, `expo-doctor` figé.
- Site : `mobile` exclu de `tsconfig.json`, `eslint.config.mjs`, `.vercelignore` ; job CI `mobile` ; AASA aligné sur les 5 chemins Android (exclusion de l'inscription en premier).

## Réserves et décisions pour Fayssal
- **Révocation Apple native** : `revokeAccessToken` (SDK JS) n'accepte qu'un jeton d'accès ; l'appli n'a qu'un code d'autorisation, elle envoie `failed`. Règle App Store 5.1.1(v) non satisfaite pour un compte Apple supprimé depuis l'appli (bloquant pour M5, pas pour TestFlight). Options : A — appel REST Firebase `accounts:revokeToken` avec le code (sans nouveau secret, à tester) ; B — route serveur avec la clé `.p8` (modifie D-018, garde-fous listés par la relecture).
- **Signature des mises à jour `expo-updates`** : à activer avant M3 ; dès maintenant, double authentification et membres minimaux sur l'organisation Expo.
- `mobile/.env.example` non créé (écriture `.env*` interdite aux agents) : liste des variables dans `mobile/README.md`.
- Icône 1024×1024 à fournir.
- Export des bundles iOS/Android non relancé après la 2e passe.

## À vérifier sur appareil / après configuration
- `eas init` (organisation izymoto), variables EAS, Team ID Apple, identifiants OAuth Google, `google-services.json`, empreinte du certificat Android dans `assetlinks.json`.
- TestFlight, APK `preview`, connexion des 3 méthodes, session conservée, recette notifications, ouverture des liens universels, suppression du compte.
- Clé Firebase de l'appli à restreindre dans Google Cloud (identifiant iOS, empreinte Android).
