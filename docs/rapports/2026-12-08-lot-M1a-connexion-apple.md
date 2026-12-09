# Rapport — lot M1a « Se connecter avec Apple » (web + serveur)

Date : 2026-12-08 · Branche : `lot/M1a-connexion-apple` · Classement : SENSIBLE (authentification) · Cadrage : `docs/plans/2026-12-08-lot-M1-socle-mobile.md` (D-018)

## Verdicts
- `dev-fullstack` : VALIDÉ AVEC RÉSERVES (2 passes ; la 2e corrige la relecture sécurité).
- `securite-reviewer` : VALIDÉ AVEC RÉSERVES, aucun constat critique ni haut. Constats moyens corrigés en 2e passe.
- `qa-tests` : VALIDÉ AVEC RÉSERVES ; suite complète verte.
- Chef : `npx tsc --noEmit` code 0 ; `npm test` 17 fichiers / 794 tests verts (sortie rapportée par l'implémenteur après la 2e passe).

## Livré
- `signInWithApple` (`contexts/AuthContext.tsx`) : profil `users/{uid}` rôle `client`, mêmes champs que Google, règles Firestore inchangées.
- Bouton « Continuer avec Apple » (`components/auth/AppleSignInButton.tsx`) sur `/connexion` et `/inscription` ; messages d'erreur (`lib/auth/socialErrors.ts`), aucune liaison automatique de comptes.
- Invitation entreprise : avertissement adresse masquée Apple ; vérification serveur inchangée.
- Suppression : reconnexion Apple + `revokeAccessToken` pour tout compte lié à Apple (avec ou sans mot de passe), échec non bloquant ; journal `account.delete` avec `appleRevocation` (déclaré par le navigateur, filtré `ok|failed`) et `appleLinked` (lu par le serveur).
- `/.well-known/apple-app-site-association` (exclusion `/chauffeur/inscription*`, puis `/chauffeur`, `/chauffeur/*` ; sans `webcredentials`) et `/.well-known/assetlinks.json`, 200 `application/json`, alimentés par `APPLE_TEAM_ID` et `ANDROID_SIGNING_CERT_SHA256` (vides tant qu'absents).
- Tests : `tests/api/well-known.test.ts`, cas ajoutés dans `tests/api/account-delete.test.ts` et `tests/rules/baseline.test.ts`.
- Correctif de test hors M1a : `tests/api/push.test.ts`, dates de course figées au 2026-12-01 rendues relatives (CI rouge sinon).

## Critères d'acceptation M1a
| Critère | État |
|---|---|
| Connexion / création Apple (adresse réelle et masquée) | code OK, à vérifier sur la prévisualisation après configuration Apple |
| E-mail déjà utilisé → message, pas de doublon ni liaison | code OK ; dépend du réglage Firebase « un compte par adresse e-mail » (à vérifier dans la console) |
| E-mail transactionnel reçu sur adresse masquée | dépend de la déclaration de `contact@izymoto.com` chez Apple (Fayssal) |
| Invitation avec compte masqué → message ; bonne adresse → acceptée | code OK, à vérifier sur la prévisualisation |
| Suppression d'un compte Apple + révocation, échec journalisé | code et tests OK ; révocation réelle à vérifier avec un vrai compte Apple |
| `.well-known` en 200 `application/json` sans redirection | tests OK ; `curl -I` à faire sur la prévisualisation |
| Règles Firestore, middleware, Stripe non modifiés | OK |
| `tsc` et `npm test` verts | OK |

## Réserves et décisions pour Fayssal
- **Ordre révocation / refus serveur** : la révocation Apple a lieu avant que le serveur puisse refuser la suppression (course en cours, solde positif, société avec membres). Le compte peut alors perdre sa liaison Apple sans être supprimé ; la personne se reconnecte avec Apple. Proposition : accepter et noter dans DECISIONS.md.
- Compte mot de passe + Apple : deux invites de reconnexion (mot de passe puis Apple). Acceptable, simplifiable plus tard.
- Nom Apple à la première connexion web : non garanti par Firebase, à vérifier en recette.
- Texte « Connexion avec Apple réussie! » calqué sur Google : à valider.

## Hors périmètre relevé (lots à planifier)
- Redirection ouverte existante sur `/connexion` (`redirectTo` accepte `/\evil.com`).
- `firestore.rules` : un client peut se passer lui-même `role: "driver"` dans `users/{uid}` (vérifier que le statut chauffeur est bien contrôlé par `drivers/{uid}`).
- `vercel.json` : `Access-Control-Allow-Origin: *` avec `Allow-Credentials: true` (D-012, restriction du CORS).
- `/inscription` ignore `redirectTo`.
- Dates figées restantes dans `tests/` (`push-qa`, `rides`, `pricing` sans `now` explicite) : sans échec aujourd'hui, à rendre relatives.
- Historique git contrôlé : aucun fichier de secret.
