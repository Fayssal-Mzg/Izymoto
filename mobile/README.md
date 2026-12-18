# Applis mobiles Izymoto (`mobile/`)

Code des applis Expo / React Native (D-015, D-018). Dossier **autonome** : son propre `package.json` et son verrou ; le site (Next.js, racine du dépôt) ne dépend pas de ce dossier (`mobile` est exclu de `tsconfig.json`, du lint et de Vercel).

```
mobile/
  apps/chauffeur/     appli Chauffeur (com.izymoto.chauffeur, schéma izymoto-chauffeur://)
  packages/shared/    Firebase, connexion, client API, notifications, liens profonds
  vitest.config.ts    tests des fonctions pures de packages/shared (D-009)
```
`apps/client` arrivera au lot M4 sur le même socle.

## Commandes (depuis `mobile/`)

```bash
npm ci                                  # installation (Node 20+)
npm run typecheck                       # types TypeScript (appli + shared)
npm test                                # tests Vitest (fonctions pures, sans réseau)
cd apps/chauffeur && npx expo-doctor    # contrôle de la configuration Expo
cd apps/chauffeur && npx expo start     # serveur de développement (client de développement requis)
```

Les connexions Apple et Google, les notifications et les liens universels exigent un **client de développement** ou une compilation EAS sur un vrai téléphone : Expo Go ne convient pas.

## Variables attendues

Aucune valeur n'est écrite dans le dépôt. En local : `apps/chauffeur/.env` (ignoré par git). Pour les compilations : variables d'environnement EAS. Seules des valeurs **publiques** (`EXPO_PUBLIC_*`) ; jamais de clé secrète (ni Stripe, ni compte de service, ni `EXPO_ACCESS_TOKEN`, ni `.p8`).

| Variable | Rôle |
| --- | --- |
| `EXPO_PUBLIC_API_BASE_URL` | URL du serveur izymoto.com du profil (sans `/` final) |
| `EXPO_PUBLIC_FIREBASE_API_KEY`, `_AUTH_DOMAIN`, `_PROJECT_ID`, `_STORAGE_BUCKET`, `_MESSAGING_SENDER_ID`, `_APP_ID` | Configuration publique Firebase du projet du profil |
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | Identifiants OAuth Google (le schéma d'URL iOS en est déduit) |
| `EAS_PROJECT_ID` | Identifiant du projet EAS (donné par `eas init`) ; sert aux notifications et à `expo-updates` |
| `GOOGLE_SERVICES_JSON` | Android, notifications : variable EAS **de type fichier** (`google-services.json`) |

Une compilation `production` échoue si une variable obligatoire manque (`app.config.ts`).

## Étapes EAS pour Fayssal (rien n'est lancé par le code)

1. `cd mobile/apps/chauffeur && npx eas-cli login` (compte membre de l'organisation Expo **IZYMOTO**), puis `npx eas-cli init` : le projet doit être créé dans l'organisation `izymoto`, pas dans un compte personnel. Noter l'identifiant donné et le déclarer comme variable `EAS_PROJECT_ID` (`app.config.ts` le lit ; ne pas laisser `eas init` l'écrire ailleurs).
2. Créer les variables d'environnement EAS dans les trois environnements :
   - `development` et `preview` : projet Firebase de **staging** et serveur de prévisualisation / staging ;
   - `production` : projet Firebase de **production** et `https://izymoto.com` (recette notifications, D-018).
3. Renseigner dans le compte Apple Developer : identifiant d'appli `com.izymoto.chauffeur` (Sign in with Apple, Push Notifications, Associated Domains), fiche App Store Connect, **clé d'API App Store Connect** pour EAS (`eas credentials`), testeurs internes TestFlight. Renseigner `APPLE_TEAM_ID` côté Vercel pour le fichier `apple-app-site-association`.
4. Firebase / Google Cloud : déclarer les applis iOS et Android `com.izymoto.chauffeur`, créer les identifiants OAuth Google (iOS, web, Android avec l'empreinte SHA-1 donnée par `eas credentials`), fournir `google-services.json` (notifications Android).
5. Première compilation, à la main (quota du forfait Expo) :
   ```bash
   cd mobile/apps/chauffeur
   npx eas-cli build --profile preview --platform ios       # iPhone enregistrés (installation interne)
   npx eas-cli build --profile preview --platform android   # APK
   npx eas-cli build --profile production --platform ios    # puis : npx eas-cli submit --platform ios
   ```
   Profils (`eas.json`) : `development` (client de développement), `preview` (installation interne), `production` (TestFlight / AAB). Numéros de version gérés par EAS (`appVersionSource: remote`, incrément automatique en production). Mises à jour JavaScript : canal `development` / `preview` / `production` selon le profil.
6. Fournir l'icône de l'appli (PNG 1024×1024) : non incluse dans ce lot.

## Révocation du jeton Apple à la suppression du compte (règle Apple 5.1.1(v))

Après la reconnexion Apple, l'appli appelle directement `POST https://identitytoolkit.googleapis.com/v2/accounts:revokeToken?key=<EXPO_PUBLIC_FIREBASE_API_KEY>` (code dans `packages/shared/src/appleRevocation.ts`) avec `{ providerId: "apple.com", tokenType: "CODE", token: <authorizationCode>, idToken: <jeton Firebase frais> }`. Google échange le code contre un jeton Apple puis le révoque. Résultat `ok` ou `failed` transmis à `/api/account/delete` (`appleRevocation`) pour le journal ; un échec ne bloque jamais la suppression.

Prérequis pour que la révocation fonctionne (sinon elle renvoie `failed`) :
- fournisseur **Apple** activé dans Firebase Authentication, avec l'identifiant d'équipe, l'identifiant de clé et la clé `.p8` « Sign in with Apple » saisis dans la console Firebase (jamais dans le dépôt) ;
- appli iOS `com.izymoto.chauffeur` déclarée dans le **même projet Firebase** que celui de la compilation (production pour `production`, staging pour `development` et `preview`).

À vérifier sur iPhone réel (non vérifiable sans appareil) : la requête REST renvoie 200 pour un code issu de la connexion native, et l'appli disparaît de « Identifiant Apple → Se connecter avec Apple » (le champ `redirectUri` que la documentation Google exige pour `CODE` n'est pas envoyé ; si Google répond 400 à cause de lui, la révocation restera `failed` et il faudra revoir le corps).

## Règles de l'appli

- Le serveur est la source de vérité : aucune logique de prix, de paiement, de statut ni de rôle dans l'appli ; l'appli ne crée ni ne modifie aucun profil (`users`, `drivers`).
- Toute écriture passe par une route de izymoto.com avec `Authorization: Bearer <jeton Firebase>` ; aucun identifiant de compte dans les corps de requête.
- Liens profonds : liste blanche (`packages/shared/src/deepLinks.ts`), `bookingId` validé, chemin inconnu → accueil, jamais d'action déclenchée.
