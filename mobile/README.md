# Applis mobiles Izymoto (`mobile/`)

Code des applis Expo / React Native (D-015, D-018). Dossier **autonome** : son propre `package.json` et son verrou ; le site (Next.js, racine du dépôt) ne dépend pas de ce dossier (`mobile` est exclu de `tsconfig.json`, du lint et de Vercel).

```
mobile/
  apps/chauffeur/     appli Chauffeur (com.izymoto.chauffeur, schéma izymoto-chauffeur://)
  apps/client/        appli Client, socle M4b1 (com.izymoto.client, schéma izymoto-client://)
  packages/shared/    Firebase, connexion, client API, notifications, liens profonds
  vitest.config.ts    tests des fonctions pures de packages/shared (D-009)
```
`apps/client` est le socle de l'appli Client (lot M4b1, D-029) ; la commande dans l'appli arrive avec M4c.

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

## Tester sur staging

Les profils `development` et `preview` de `eas.json` doivent viser le **staging** : projet Firebase de staging (ex. `izymoto-staging-1dec9`) et serveur de prévisualisation / staging, jamais la production. Le profil `production` vise `izymoto` et `https://izymoto.com`.

Garde-fou (`apps/chauffeur/config-guard.js`, appelé par `app.config.ts`) : une compilation de profil `preview` ou `development` **échoue** si `EXPO_PUBLIC_FIREBASE_PROJECT_ID` vaut `izymoto` ou si `EXPO_PUBLIC_API_BASE_URL` vaut `https://izymoto.com` (ou `https://www.izymoto.com`). Le message nomme la variable en cause. Depuis le lot « variante staging », ce contrôle est étendu (variante, profil, canal) : voir « Variante staging » ci-dessous. L'appli relit le même contrôle au lancement (profil mémorisé dans la configuration compilée) et affiche « Configuration refusée » au lieu de démarrer. C'est le miroir de la garde `production` (variables obligatoires, URL exacte). Il ne protège pas une mise à jour JavaScript publiée à la main avec les mauvaises variables : vérifier l'environnement EAS avant `eas update`.

Pour tester :
1. Déclarer les variables EAS `development` et `preview` avec les valeurs de staging (voir plus haut).
2. Amorcer le staging : `npm run seed:staging` (voir l'en-tête de `scripts/seed-staging.mjs` ; refuse tout projet qui n'est pas un staging ou un émulateur). Le script crée des comptes fictifs, des réservations, `ridePool` (réservations `awaiting_driver`) et l'historique `driverRides` du chauffeur de test, avec les mêmes fonctions que le serveur (`lib/rides/pool.ts`). Node 22.18 ou plus requis pour cette partie.
3. Compiler `preview` (voir « Étapes EAS ») et se connecter avec le compte `chauffeur` du seed.

## Build unique staging (M3c, M3e, M3f et variante staging)

Un seul build de prévisualisation regroupe les lots M3, M3b, M3c (documents), M3d, M3e (gains), M3f (annulation, rappel) et la variante staging. À lancer depuis le dossier `mobile/apps/chauffeur` de la branche `lot/M3-build-staging` :

```powershell
npx eas-cli build --profile preview --platform android
```

Le profil `preview` fixe `APP_VARIANT=staging` : appli `com.izymoto.chauffeur.staging`, schéma `izymoto-chauffeur-staging` (même liste blanche de liens que la production), aucun lien https izymoto.com. Les variables EAS `preview` doivent viser le staging (voir « Tester sur staging » et « Variante staging »).

**Pas d'`eas update` pour l'instant** (décision de Fayssal : tant que la signature des mises à jour n'est pas en place). Les scripts `npm run update:preview` et `npm run update:production` restent dans le dépôt mais **ne doivent pas être utilisés** ; tout changement passe par un nouveau build.

## Variante staging

Raison : Firebase refuse qu'une même combinaison package + empreinte SHA-1 soit déclarée dans deux projets ; `com.izymoto.chauffeur` est enregistré en production. Les profils `development` et `preview` produisent donc une appli **distincte**, installable à côté de celle de production. `APP_VARIANT` (dans `env` de chaque profil de `eas.json`) choisit l'identité ; `app.config.ts` la lit.

| | `staging` (profils `preview`, `development`) | `prod` (profil `production`) |
| --- | --- | --- |
| Android `package` / iOS `bundleIdentifier` | `com.izymoto.chauffeur.staging` | `com.izymoto.chauffeur` |
| Nom affiché | `Izymoto Chauffeur (staging)` | `Izymoto Chauffeur` |
| Schéma | `izymoto-chauffeur-staging` | `izymoto-chauffeur` |
| Liens https izymoto.com (intent filters Android `autoVerify`, `associatedDomains` iOS) | **aucun** (sinon l'appli de test revendiquerait les liens de production) | oui |
| `slug`, projet EAS (`EAS_PROJECT_ID`), permissions, plugins, `allowBackup: false`, `google-services.json` (`GOOGLE_SERVICES_JSON`) | identiques | identiques |

Garde-fou (`config-guard.js`, `assertVariantConfig`) : la configuration est refusée (message en français) si
- un profil EAS est défini sans `APP_VARIANT` valide (`staging` ou `prod`) ;
- `production` n'a pas la variante `prod`, ou `preview` / `development` n'ont pas la variante `staging` ;
- `staging` vise le projet Firebase `izymoto` ou un serveur `izymoto.com` / `*.izymoto.com` ;
- `prod` n'a pas le projet Firebase `izymoto` et `EXPO_PUBLIC_API_BASE_URL` exactement `https://izymoto.com`.

Le même contrôle est refait au lancement de l'appli (variante et profil mémorisés dans la configuration compilée, canal de mises à jour `Updates.channel`) : écran « Configuration refusée » au lieu de démarrer.

Défaut hors EAS (`expo start` local, tests, `expo prebuild` à la main) : sans `APP_VARIANT` ni profil, la variante est **staging**. C'est le choix le plus sûr : un binaire compilé à la main ne peut ni prendre l'identité de production ni revendiquer ses liens. Conséquence : avec des variables de production dans le shell, la configuration est refusée ; pour viser la production à la main, définir `APP_VARIANT=prod` ET les variables de production. `eas update` n'ayant pas de profil de compilation : définir `APP_VARIANT` (ex. `$env:APP_VARIANT="prod"` pour un `eas update` du canal `production`).

À déclarer côté Firebase / Google / Apple pour `com.izymoto.chauffeur.staging` (rien n'est fait par le code), dans le projet Firebase **staging** :
- Android : application avec ce package et les empreintes SHA-1 / SHA-256 de la clé de signature staging (ci-dessous) ; télécharger son `google-services.json` et le déclarer en variable EAS de type fichier `GOOGLE_SERVICES_JSON` pour `development` et `preview`.
- Connexion Google : client OAuth **Android** (package + SHA-1) ; client OAuth **iOS** dont l'identifiant de bundle est `com.izymoto.chauffeur.staging` : `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` en staging doit être ce client (le schéma d'URL de retour `com.googleusercontent.apps.<id>` en est déduit par `app.config.ts`) ; le client web de staging reste `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`.
- Connexion Apple : identifiant d'appli Apple Developer `com.izymoto.chauffeur.staging` (Sign in with Apple, Push Notifications), application iOS du même identifiant dans Firebase staging.
- Liens universels : aucun en staging. Un lien `izymoto-chauffeur-staging://course/<id>` ouvre la même liste blanche de chemins (`packages/shared/src/deepLinks.ts`).
- Les notifications (jeton Expo, clé FCM / APNs) se rattachent à ce package / identifiant : configurer FCM (`google-services.json`) et la clé APNs d'EAS pour le nouvel identifiant.

Clé de signature Android de `com.izymoto.chauffeur.staging` et empreintes (PowerShell, depuis `mobile/apps/chauffeur`). Le dépôt n'est pas lié à un compte : se connecter d'abord à l'organisation IZYMOTO.

```powershell
npx eas-cli login
$env:EAS_PROJECT_ID = "<identifiant du projet EAS>"   # ce que `eas init` a donné ; sans lui la config n'a pas de projectId
npx eas-cli credentials -p android
# Menu : choisir le profil « preview »
#   -> « Keystore: Manage everything needed to build your project »
#   -> « Set up a new keystore » (accepter de le générer sur les serveurs d'EAS)
# Relancer la commande et choisir de nouveau « preview » : les identifiants affichés comprennent
# « SHA1 Fingerprint » et « SHA256 Fingerprint » (à déclarer dans l'appli Android de Firebase staging).
```

Alternative locale (clé que vous conservez vous-même ; ne jamais la committer, `*.jks` est ignoré) :

```powershell
keytool -genkeypair -v -storetype JKS -keystore izymoto-staging.jks -alias izymoto-staging -keyalg RSA -keysize 2048 -validity 10000
keytool -list -v -keystore izymoto-staging.jks -alias izymoto-staging   # lit SHA1 et SHA256
```
Cette clé locale ne signe les compilations EAS que si elle est importée dans EAS (`eas credentials`, « credentials.json ») ; préférer la clé générée par EAS ci-dessus.

Contrôles Firebase supplémentaires : en staging, le domaine d'authentification (`EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN` = `izymoto.firebaseapp.com` ou `izymoto.web.app`) et le stockage (`EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET` = `izymoto.appspot.com` ou `izymoto.firebasestorage.app`) de production sont refusés ; en prod, le domaine d'authentification doit être l'un des deux de production et le stockage, s'il est renseigné, l'un des deux de production (casse, espaces, schéma ignorés). Une URL de serveur illisible (`https://izymoto.com:99999`, `http:izymoto.com`, `https:/izymoto.com`) est refusée en staging. Au lancement, la configuration Firebase embarquée est contrôlée de la même façon.

Mises à jour JavaScript (`eas update`) : ne jamais lancer `eas update` à la main. Utiliser, depuis `mobile/apps/chauffeur` :

```powershell
npm run update:preview -- --message "texte"      # APP_VARIANT=staging, --channel preview, --environment preview
npm run update:production -- --message "texte"   # APP_VARIANT=prod, --channel production, --environment production
```
(`scripts/eas-update.mjs`, sans dépendance, compatible PowerShell : il définit `APP_VARIANT` puis lance `npx eas-cli update`, et refuse `--channel`, `--branch` et `--environment` passés en plus.) Lu dans eas-cli 28.3.1 : `eas update` ne définit aucun indicateur propre à la mise à jour dans l'environnement de `app.config.ts` ; seul `EXPO_NO_DOTENV=1` est posé, et il l'est aussi par `eas credentials` et `eas build`, donc inutilisable pour détecter une mise à jour. Sans le script, `APP_VARIANT` absent donne la variante staging, et le garde-fou refuse alors la configuration si l'environnement est celui de la production. Le profil de compilation (`EAS_BUILD_PROFILE`) est absent pendant `eas update`.

Identifiant natif : le contrôle au lancement ne compare pas la variante à l'identifiant natif de l'appli, car `expo-constants` ne l'expose pas (`expoConfig` vient du manifeste, donc d'une mise à jour OTA) et `expo-application` n'est pas une dépendance directe de l'appli (l'ajouter demande un accord).

Résolution de la configuration par `eas credentials` (lu dans le code d'eas-cli 28.3.1, sans connexion à EAS) : la commande choisit le profil (menu interactif, pas d'option `--profile`), puis évalue `app.config.ts` avec l'`env` de ce profil de `eas.json` : `APP_VARIANT=staging` est donc pris en compte sans rien définir dans le shell. En revanche elle ne charge **pas** les variables de l'environnement EAS hébergé (`EXPO_PUBLIC_*`, `EAS_PROJECT_ID`) : c'est pourquoi `EAS_PROJECT_ID` se définit dans le shell. Aucun profil EAS n'est alors défini (`EAS_BUILD_PROFILE` absent), le garde-fou ne contrôle donc que la variante et les `EXPO_PUBLIC_*` du shell. Pour être certain, ajouter `$env:APP_VARIANT = "staging"` avant la commande (même valeur que celle du profil).

Vérifier la configuration résolue (variables factices non production pour staging) :

```powershell
$env:APP_VARIANT = "staging"
$env:EXPO_PUBLIC_FIREBASE_PROJECT_ID = "izymoto-staging-1dec9"
$env:EXPO_PUBLIC_API_BASE_URL = "https://izymoto-staging.vercel.app"
npx expo config --type public --json     # attendu : package / bundleIdentifier ...staging, scheme izymoto-chauffeur-staging, pas d'intentFilters ni associatedDomains
```

## Fonctionnement de l'appli Chauffeur (lot M3)

- **En service / hors service** : `POST /api/driver/availability` ; la fiche `drivers/{uid}` est écoutée en temps réel (suspension ou refus par l'admin : retour à « Votre compte »). L'appli n'écrit jamais dans Firestore.
- **Offres** : écoute de `ridePool` seulement si le compte est actif ET en service, arrêtée avant de passer hors service. « Masquer » est local (AsyncStorage, par compte).
- **Course** : `/course/{id}` ; accepter, démarrer, terminer, libérer (motif obligatoire, 500 caractères) par `/api/rides/*`, toujours après confirmation. Une notification ou un lien n'exécute jamais d'action.
- **Itinéraire** : liens `https://waze.com/ul` et `https://www.google.com/maps/dir` (départ si « assigned », arrivée si « in_progress »).
- **Notifications** : réenregistrement au lancement, au retour au premier plan (au plus toutes les 30 s) et au changement de jeton. Réponse 202 de `/api/push/register` : l'appli attend le défi `push_verify` (jamais affiché ni routé) et le renvoie à `/api/push/verify` seulement si elle vient de recevoir ce 202 ; après un redémarrage de l'appli, la mémoire de l'attente est perdue et le prochain réenregistrement relance un défi.

## Partage de position pendant la course (lot M3b, D-023)

- **Quand** : de l'acceptation à la fin de la course, et seulement dans la fenêtre ouverte par le serveur (`bookings.trackingOpensAt` = départ − 60 min ; course démarrée : toujours). Une seule course est partagée à la fois. Hors course, rien n'est envoyé.
- **Comment** : `expo-location` (`startLocationUpdatesAsync`) + `expo-task-manager` ; la tâche (`src/location/task.ts`, importée en tête de `app/_layout.tsx`) écrit `rideLocations/{bookingId}` (SEULE écriture Firestore de l'appli, écart à D-020 acté) : `driverId`, `lat`, `lng` (5 décimales), `heading`, `speed`, `accuracy`, `ts` = `serverTimestamp()`. Cadence : relevé toutes les ~4 s, envoi si ≥ 4 s et (≥ 10 m ou cap > 20°), signe de vie toutes les 30 s à l'arrêt ; relevé de plus de 10 s ou de plus de 200 m de précision jamais envoyé ; une écriture en vol à la fois. L'appli n'efface jamais ce document (les règles l'interdisent) : le serveur s'en charge.
- **Arrêt** : fin / libération / annulation de la course (la course disparaît de la liste écoutée), refus des règles (`permission-denied`), fiche non active, déconnexion, suppression du compte (avant `signOut`), permission retirée.
- **Android** : service de premier plan (notification permanente « Course en cours : position partagée »), arrêté si l'appli est fermée (`killServiceOnDestroy`) ; reprise automatique à la réouverture. **Aucune** permission « position en arrière-plan » (`ACCESS_BACKGROUND_LOCATION` bloquée dans `app.config.ts`). Le service ne peut démarrer qu'appli ouverte.
- **iOS** : autorisation « Lorsque l'app est active » + mode d'arrière-plan `location` (barre bleue visible) ; pas de « Toujours » ; si l'appli est tuée, le partage reprend à la prochaine ouverture.
- **Permission** : demandée seulement quand une course doit être partagée, après un écran d'information (`app/permission-position.tsx`). Refusée : la course reste entièrement possible, bandeau « Position non partagée » + « Activer » (écran d'information, ou réglages du téléphone si le refus est définitif).
- **Nouvelle compilation native obligatoire** (nouveaux modules natifs, manifeste Android, Info.plist, manifeste de confidentialité iOS) : une mise à jour `expo-updates` ne suffit pas. Lancée par Fayssal : `npx eas-cli build --profile preview --platform android`.
- **Tester sur staging** (jamais en production, D-023), sur un vrai téléphone Android : accepter une course du seed → notification permanente → positions dans `rideLocations/{id}` (console staging) toutes les ~4 s en roulant ; écran verrouillé 10 min ; arrêt de 2 min : une écriture par 30 s au plus ; tuer l'appli puis la rouvrir : reprise ; terminer / libérer : arrêt et document effacé par le serveur ; course à plus de 60 min : « Le partage de position démarrera… » ; permission refusée : bandeau, course possible. Contrôle du manifeste fusionné de la compilation : `aapt dump permissions app.apk` ne doit PAS lister `ACCESS_BACKGROUND_LOCATION` (le manifeste du projet contient `tools:node="remove"` pour cette permission).
- Fiches stores (à remplir par Fayssal, voir le plan § 8) : Play « service de premier plan : position », « Sécurité des données » ; Apple : texte d'usage, manifeste de confidentialité (`PreciseLocation`, lié, sans pistage), justification de `UIBackgroundModes: location`.

## Documents du chauffeur (lot M3c, D-020 / D-021 / D-023)

- **Écran « Mes documents »** (`app/documents.tsx`) : ouvert aux comptes **actifs et en attente** (jamais refusés ni suspendus), depuis l'accueil, le profil et l'écran d'attente (« Compléter mes documents », « n sur 5 documents obligatoires reçus »). Un compte en attente n'accède à rien d'autre (ni offres, ni course, ni notifications). États : « À déposer », « Reçu le JJ/MM/AAAA — en cours de vérification » (voir, remplacer, supprimer), « Validé » (voir seulement : « Contactez Izymoto pour remplacer un document validé. »). Un compte actif peut déposer un type encore manquant. L'état est lu en temps réel sur `drivers/{uid}` (liste des documents seulement ; le chemin Storage n'est jamais affiché).
- **Envoi** (`packages/shared/src/documentUpload.ts`) : fichier local lu en Blob → `POST /api/driver/documents/upload-url` → `PUT` vers l'URL signée (seulement `https://storage.googleapis.com/<bucket de l'appli>/…`, format chemin émis par le serveur, bucket = `EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET`, absent = refus ; avec **uniquement** `Content-Type` et `x-goog-content-length-range` fournis par le serveur, jamais d'`Authorization`) → `POST /api/driver/documents/finalize`. Aucun nouvel essai automatique ; `UPLOAD_ALREADY_USED` vaut succès. Suppression : `DELETE /api/driver/documents` (compte en attente). Consultation : `GET /api/driver/documents/{type}` au toucher (lien signé de 5 min, jamais conservé ; image en aperçu **en mémoire** (téléchargée sans jeton puis affichée en data URI : aucun cache d'images Fresco/iOS ; libérée à la fermeture de l'aperçu et au démontage), PDF ouvert (Linking, arbitrage Fayssal) après « Le PDF sera téléchargé sur votre téléphone. »). Toute écriture passe par le serveur avec le jeton Firebase ; aucun identifiant de compte dans les corps.
- **Photos** (`src/documentPicking.ts`, seul fichier natif) : `expo-image-picker` (appareil photo ou galerie, sans édition, `exif: false`), puis **toujours** un ré-encodage JPEG par `expo-image-manipulator` (côté long ≤ 2000 px, jamais d'agrandissement, qualité 0,7 ; si > 10 Mo, second passage 1600 px / 0,5). **EXIF** : la photo est redessinée puis encodée à neuf (`UIImage.jpegData` sur iOS, `Bitmap.compress` sur Android) ; ni l'une ni l'autre ne recopient les métadonnées du fichier d'origine, donc la position GPS disparaît ; l'orientation est appliquée dans les pixels (iOS : `ImageFixOrientationTransformer` ; Android : décodage par Glide, qui applique l'orientation EXIF par défaut, point non lisible dans les sources installées). Le code d'expo-image-manipulator ne contient aucune lecture ni écriture d'EXIF ; la preuve définitive reste `exiftool` sur une photo réelle prise avec la localisation activée. **PDF** : `expo-document-picker` (`application/pdf`, copie dans le cache privé de l'appli, sans iCloud) ; au-delà de 10 Mo, refus local sans appel au serveur ; pas de PDF pour la photo de la moto. Le serveur contrôle de toute façon les octets du fichier.
- **Permissions** : seule `CAMERA` s'ajoute (fournie par le manifeste d'`expo-image-picker`, non visible dans le manifeste du projet, à contrôler dans l'APK). Bloquées dans `app.config.ts` : `RECORD_AUDIO`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_VISUAL_USER_SELECTED` (inutile : le sélecteur de photos du système n'exige aucune permission et aucune bibliothèque installée ne la déclare), `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE` (la galerie passe par le sélecteur de photos du système). iOS : textes d'usage en français pour l'appareil photo et les photos, pas de micro ; manifeste de confidentialité : `PhotosorVideos` et `OtherUserContent` (liés, sans pistage, fonctionnalité de l'appli). Permission de l'appareil photo refusée : message + « Ouvrir les réglages ».
- **Cache** : aucun stockage persistant de l'appli. Après chaque envoi (réussi OU échoué) et en cas d'échec de préparation, les fichiers temporaires sont effacés : photo ré-encodée (chaque passage), photo d'origine si c'est une copie du cache de l'appli, copie du PDF. Accord de Fayssal du 2026-12-13 pour `expo-file-system` (~58.0.16), **uniquement** à cet usage (`src/tempFiles.ts`, logique pure testée dans `packages/shared/src/tempFiles.ts`). Seuls les fichiers situés dans le cache de l'appli sont effacés (`isInAppCache` : jamais la galerie, `content://`, `ph://`, ni une traversée `..`) ; fichier absent = sans erreur ; un échec d'effacement ne masque jamais le résultat de l'envoi. Aucune lecture de fichier par `expo-file-system` (l'envoi lit le Blob via `fetch`). Aucune permission ajoutée (contrôlé par prebuild hors dépôt).
- **Nouvelle compilation native obligatoire** (nouveaux modules, `NSCameraUsageDescription`, manifeste Android). Contrôle du manifeste fusionné de l'APK : `aapt dump permissions app.apk` ne doit ajouter que `CAMERA` aux permissions existantes, et ne lister ni `RECORD_AUDIO`, ni `READ_MEDIA_*`, ni `READ_/WRITE_EXTERNAL_STORAGE`.
- **Vérifications ajoutées sur appareil** : après « Voir » sur une image, le cache de l'appli ne contient aucune image (`adb shell run-as com.izymoto.chauffeur ls cache` : pas de `image_cache`) ; sur iOS, après un dépôt, plus de copie dans `tmp/` de l'appli (ni `ImageManipulator`, ni `ImagePicker`, ni `DocumentPicker`).
- **Tester sur staging** (jamais en production), Android réel : compte `pending` du seed → « Compléter mes documents » ; photo, galerie, PDF ; « Reçu le… » ; remplacer, supprimer ; compte `active` : « Validé », pas de remplacement (requête forcée : 409 et message) ; photo prise avec la localisation activée → `exiftool` sur la copie admin : aucune balise GPS, orientation correcte ; PDF > 10 Mo refusé avant tout appel ; faux PDF refusé avec message ; 21e dépôt dans l'heure : message de quota ; « Voir » : image affichée, PDF après avertissement, lien mort après 5 min ; permission refusée : message + réglages ; compte `blocked` : pas d'accès à l'écran.

## Gains estimés du chauffeur (lot M3e, D-023)

- **Écran « Mes gains »** (`app/gains.tsx`) : bouton de l'accueil, comptes **actifs** seulement (bloc `kind === "active"` du `_layout.tsx`) ; **aucun lien profond** (liste blanche inchangée, testée). Sélecteur Semaine (lundi → dimanche) / Mois civil, navigation vers le passé seulement (› désactivée sur la période en cours), heure locale du téléphone.
- **Source** : `driverRides/{uid}/rides` en lecture seule (aucune nouvelle route, aucune écriture). Part de chaque course = `driverShareCents` écrit par le serveur à l'acceptation ; **l'appli ne recalcule jamais la commission** (pas de repli « prix × 0,8 »). Calcul pur dans `packages/shared/src/earnings.ts` : statuts `completed` (encaissé) et `completed_by_driver` (en attente d'encaissement, `action_required` compris), somme en centimes entiers ; une part illisible (absente, négative, décimale, non numérique) n'est jamais comptée (« Montant indisponible »).
- **Choix provisoires** (questions d'argent du plan ouvertes, aucune autre règle inventée) : liste BLANCHE des paiements : `completed` compté « encaissé » seulement si `paymentStatus` ∈ {`captured`, `paid_wallet`}, `completed_by_driver` compté « en attente » seulement si ∈ {`authorized`, `card_saved`, `hold_in_progress`, `action_required`, `captured`, `paid_wallet`} ; `failed` / `released` = « Paiement non abouti — non comptée » ; toute autre valeur, absente ou d'une autre casse = « Statut de paiement à vérifier — non comptée », hors total (écart volontaire au site, à confirmer par Fayssal, Q2) ; part au-delà de 1 milliard de centimes = montant indisponible ; date de rattachement = date de la course, sinon de création ; `prix` affiché tel quel, sans précision TTC / HT ; frais, pourboires, suppléments, captures partielles ignorés (la part n'est pas recalculée côté serveur).
- **Mention permanente** : « Montants estimés à partir de vos courses terminées, après commission Izymoto de 20 %. Le montant effectivement versé fait foi. » Le taux est une constante d'affichage, comparée par un test à `COMMISSION_RATE` de `lib/rides/pool.ts`.
- **Compte de versement** : `subscribeDriverPayoutAccount` lit `drivers/{uid}` et ne transmet que `{ ibanMasked }` (« FR76 •••• 0189 », ou « •••• 0189 » si l'IBAN fait moins de 20 caractères ; 8 caractères réels au plus, ou « Non renseigné »). L'IBAN complet ne sort jamais de cette fonction (ni état React, ni journal, ni erreur : seul le code d'erreur est transmis) ; la lecture n'existe que sur l'écran. Aucun champ de saisie : « Pour modifier vos coordonnées bancaires, contactez Izymoto » + bouton vers l'Aide. Rappel : la politique de confidentialité affirme que l'IBAN n'est « jamais sur nos serveurs » alors qu'il est dans `drivers/{uid}.bank` (question 7 du plan, à trancher par Fayssal).
- **Accessibilité** : montants lus en toutes lettres (« 412 euros et 80 centimes »), IBAN lu « masqué ».
- **Aucune dépendance, aucun module natif, aucun changement de configuration** : une mise à jour JavaScript (EAS Update) suffit.
- **Tester sur staging** (jamais en production) : 1 course `completed` (80,00 €), 1 `completed_by_driver` (40,00 €), 1 `cancelled`, 1 `completed_by_driver` avec paiement `failed`, 1 `in_progress` → « Semaine » : total 120,00 €, encaissés 80,00 €, en attente 40,00 €, la course en échec « non comptée », l'annulée et l'en cours absentes. Vérifier : chaque part = `driverShareCents` de `driverRides` ; bornes de semaine (course le dimanche 23:59 et le lundi 00:00) ; › grisée sur la période en cours ; mention visible dans tous les états (vide, chargement, erreur) ; IBAN masqué ou « Non renseigné » ; « Contacter Izymoto » ouvre l'Aide ; compte `pending` sans accès ; `izymoto-chauffeur://gains` ouvre l'accueil ; mode avion : l'écran reste lisible (chargement tant que rien n'est en cache) et se met à jour au retour du réseau ; aucune écriture Firestore (console Firebase) ; aucun IBAN complet dans `adb logcat` / la console Metro.

## Annulation et rappel avant départ (lot M3f, D-023)
- **Course annulée** : notification envoyée par le serveur au chauffeur assigné (libellés fixes, date et heure seulement). Toucher la notification ouvre « Mes courses » (la course y figure « Annulée ») ; reçue appli ouverte, elle retire aussi le rappel local de la course. Aucune action n'est déclenchée.
- **Rappel** : notification locale programmée sur le téléphone, 60 min avant le départ d'une course assignée (`packages/shared/src/reminders.ts`, fonctions pures). Contenu construit uniquement à partir de l'identifiant de course et de la date de départ (heure de Paris) : « Course dans 60 min / Départ prévu à 14 h 30. » ; `data` = `{ type: "ride_reminder", bookingId }`. Toucher le rappel ouvre la course, sans rien accepter ni démarrer.
- **Synchronisation** : à chaque changement de mes courses, au retour au premier plan et à l'octroi de la permission. 20 rappels au plus ; une course à moins de 61 min du départ n'a pas de rappel. Rien n'est programmé sans la permission de notifications. Seules les notifications programmées dont l'identifiant commence par `ride_reminder:` sont lues ou annulées.
- **Annulation de tous les rappels** : déconnexion, déconnexion forcée, suppression du compte et compte non actif (suspendu, refusé, en attente).
- **Limites** : sur Android, sans permission « alarmes exactes » (non demandée), le rappel peut arriver avec quelques minutes de décalage. Une course annulée appli fermée garde son rappel jusqu'à la prochaine ouverture (la notification « Course annulée » arrive avant ; l'écran indique « Cette course n'est plus disponible »).
- **Livraison** : aucune mise à jour à distance (`eas update`) tant que la signature expo-updates n'est pas en place ; le lot part dans le prochain build preview (variante staging). Aucune nouvelle permission, aucun changement natif.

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

## Appli Client (M4b1, D-029)

Paquet `@izymoto/client` (`mobile/apps/client`), même organisation que le Chauffeur : `APP_VARIANT`, garde-fou (`config-guard.js`), Expo Router, SDK JavaScript `firebase`. Aucune modification de `packages/shared` ni de l'appli Chauffeur.

| | `staging` (profils `preview`, `development`) | `prod` (profil `production`) |
| --- | --- | --- |
| Android `package` / iOS `bundleIdentifier` | `com.izymoto.client.staging` | `com.izymoto.client` |
| Nom affiché | `Izymoto (staging)` | `Izymoto` |
| Schéma | `izymoto-client-staging` | `izymoto-client` |

- **À créer côté Expo (organisation IZYMOTO)** : projet `izymoto-client` (slug `izymoto-client`, owner `izymoto`) ; son identifiant est `EAS_PROJECT_ID` (variable d'environnement, jamais dans le dépôt). Variables EAS `development`, `preview` et `production` du projet : mêmes noms que le tableau « Variables attendues » ; staging = projet Firebase de staging et serveur de staging, jamais la production. Aucun `eas init` n'est lancé par le code.
- **Identifiants staging à déclarer** (rien n'est fait par le code), dans le projet Firebase **staging** : application Android `com.izymoto.client.staging` (SHA-1 / SHA-256 de la clé de signature staging, `google-services.json` en variable EAS de type fichier `GOOGLE_SERVICES_JSON`) ; client OAuth Google Android et client OAuth **iOS** de bundle `com.izymoto.client.staging` (`EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`) ; identifiant Apple Developer `com.izymoto.client.staging` (Sign in with Apple, Push Notifications).
- **Liens** (M4e) : liste blanche dans `apps/client/src/deepLinks.ts` (accueil, `compte`, `aide`, `t/{jeton}` -> suivi d'un trajet partagé). Liens universels `https://<hôte de EXPO_PUBLIC_API_BASE_URL>/t/{jeton}` seulement (`associatedDomains` iOS, `intentFilters` Android `autoVerify`, générés par `app.config.ts` ; staging = serveur de staging, jamais izymoto.com). Côté serveur : `APPLE_TEAM_ID` et `ANDROID_CLIENT_SIGNING_CERT_SHA256` alimentent `/.well-known/*`. Le retour 3-D Secure reste le schéma de l'appli (`stripe-redirect`).
- **Permissions Android** : position **au premier plan seulement** (FINE et COARSE, pour centrer la carte et pré-remplir le départ) ; `ACCESS_BACKGROUND_LOCATION`, appareil photo, micro et fichiers restent bloqués dans `app.config.ts`. Le plugin `expo-location` n'active aucun mode d'arrière-plan ni service de premier plan ; texte d'autorisation en français.
- **Carte (M4c-0)** : `react-native-maps` ; Android = Google Maps, clé lue au build dans la variable EAS `GOOGLE_MAPS_ANDROID_API_KEY` (`android.config.googleMaps.apiKey`, clé restreinte au package et à « Maps SDK for Android ») ; absente, la carte est remplacée par un fond neutre (l'appli ne plante pas) ; iOS = Apple Maps, sans clé. Dépendances natives ajoutées : `react-native-maps`, `expo-location`, `@stripe/stripe-react-native` (installée pour le lot paiement M4d, pas encore utilisée). Une nouvelle compilation native est nécessaire.
- **Accueil et commande (M4c)** : l'accueil est une carte plein écran + « Où allez-vous ? » + puces (Domicile, Travail, CDG, Orly, Gare du Nord, Gare de Lyon) + menu. Parcours : `recherche` (départ = position, adresse donnée par le géocodage inverse du serveur `GET /api/client/places/reverse` ; le géocodeur du téléphone n'est qu'un repli quand le serveur répond `maps_unavailable` ; autocomplétion par le serveur avec jeton de session et anti-rebond de 300 ms ; dernières adresses en local, 10 au plus, effacées à la déconnexion) → `proposition` (itinéraire tracé depuis la polyligne du serveur, **prix ferme** du serveur, durée, « Maintenant / Plus tard » en heure de Paris, 15 min à 1 an, options repliées, un seul bouton) → `paiement` (« bientôt disponible », M4d). `lieux` : Domicile, Travail, autres via `/api/client/saved-places`.
- **API Client** : `apps/client/src/api/` (contrat : `docs/api/client-v1.md`, branche du lot serveur M4a). Jeton Firebase en `Authorization: Bearer` sur chaque appel, base `EXPO_PUBLIC_API_BASE_URL`, délai de 15 s, erreurs du contrat traduites en messages courts, aucun identifiant de compte dans les requêtes, aucun jeton ni corps ni adresse dans les journaux. L'appli ne calcule aucun prix : « Commander » envoie `quoteId` et le prix affiché (`expectedTotalCents`) ; 409 `quote_expired` / `price_changed` → nouveau devis silencieux et nouveau montant à valider.
- **« Commander » avant M4d** : l'appli appelle `POST /api/client/orders`, qui prépare seulement l'empreinte Stripe (PaymentIntent non confirmé, Customer) ; **aucune réservation n'est créée** (elle l'est par `finalize`, après autorisation du paiement, lot M4d). Les secrets de paiement renvoyés (`clientSecret`, clé éphémère) sont ignorés et ne sont ni stockés ni journalisés. Un devis ne donne qu'une commande : en rappelant la route avec le même devis, le serveur renvoie les mêmes paramètres.
- **Paiement (M4d)** : « Commander » → `POST /api/client/orders` → PaymentSheet Stripe (Customer + clé éphémère : carte enregistrée ; Google Pay FR/EUR, mode test hors variante prod ; pas d'Apple Pay ni de portefeuille en v1, D-034) → `POST /api/client/orders/{id}/finalize` → « Recherche d'un chauffeur » (provisoire, M4e). Variable publique `EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY` (`pk_test_…` en staging ; une clé `pk_live_` hors variante prod, ou toute valeur qui n'est pas `pk_…`, est refusée à la configuration et au lancement ; obligatoire pour un profil `production`). Seul l'identifiant de commande est mémorisé localement (par compte, effacé à la déconnexion et à la suppression du compte) pour relancer `finalize` après une fermeture de l'appli ; le webhook du serveur crée aussi la réservation. Une nouvelle compilation native est nécessaire (plugin Stripe).
- **Profil** : `users/{uid}` créé par le SDK Firestore avec exactement les clés autorisées par `firestore.rules` (`role: "client"`, `isAdmin: false`) ; téléphone saisi au format français (+33), **non vérifié** : la vérification par SMS est le lot M4b2. Un compte `role: "driver"` ou `isAdmin: true` n'utilise pas l'appli (écran d'information + déconnexion, aucune écriture).

```bash
cd mobile/apps/client
npx expo config --type public --json     # avec APP_VARIANT et variables de staging factices (voir « Variante staging »)
npx expo export --platform android       # vérifie que le bundle compile (sans EAS)
cd ../.. && npx vitest run apps/client   # tests de l'appli Client
```

Compilation de test (lancée par Fayssal, pas par le code) : `cd mobile/apps/client && eas build --profile preview --platform android` (APK staging).

## Vérification du téléphone par SMS (M4b2, D-034)

**Parcours.** Écran unique `verifier-telephone` (numéro, puis code à 6 chiffres ; lecture automatique du SMS sur Android par le module natif, sans dépendance de plus). Proposé après l'inscription (une fois par lancement, « Plus tard » possible) et **exigé avant la première commande** (`proposition`). `compte` ouvre le même écran pour changer de numéro (nouvelle vérification). Numéros étrangers acceptés ; pays refusés par l'appli ET par le serveur hors UE, GB, CH, NO, IS, LI, MC, AD, US, AE, SA, QA, KW, BH, OM, MA, avec une longueur plausible pour FR, +1, GB, ES, CH, MA (`src/phoneCountries.ts` = `lib/phone/countries.ts`, un test compare les listes).

**Chaîne technique.**
1. `POST /api/client/phone/authorize { phoneNumber (E.164 strict), deviceId }` : le serveur contrôle le pays et les plafonds avant CHAQUE SMS.
2. `@react-native-firebase/auth` `verifyPhoneNumber` envoie le SMS. Ce module a sa propre session native mais cette fonction n'en ouvre aucune (code natif Android lu : `onVerificationCompleted` ne fait que transmettre le code).
3. `PhoneAuthProvider.credential(verificationId, code)` du SDK JavaScript, puis `linkWithCredential` (ou `updatePhoneNumber` si un numéro est encore lié) rattachent le numéro au compte de la session JavaScript : même service Identity Toolkit, l'identifiant de vérification est un `sessionInfo` valable pour tout client du projet ; aucun second compte, aucune seconde session. Le rattachement n'est qu'une PREUVE de possession.
4. Jeton rafraîchi, puis `POST /api/client/phone/confirm` : le serveur lit `phone_number` dans le jeton Firebase vérifié, relit le compte (`getUser`, anti-rejeu d'un jeton périmé), écrit `phoneVerified`, `phoneNumber`, `phoneVerifiedNumber`, `phoneVerifiedAt` dans `users/{uid}` (Admin SDK), puis **retire le numéro du compte Firebase** (dans TOUS les cas : succès, refus ou erreur, via un `finally`) (`updateUser(uid, { phoneNumber: null })`) : un numéro vérifié n'est pas un moyen de connexion et « vérifié » ne vit que dans Firestore. Un numéro vérifié n'appartient qu'à un compte ; au transfert, l'ancien porteur perd la vérification. Déjà vérifié pour ce numéro : `/confirm` répond OK (et relance le retrait). L'appli n'écrit jamais ces champs (règles Firestore : liste blanche, testé). Un numéro refusé au rattachement (porté par un autre compte Firebase, cas anormal) donne un message neutre : « Impossible de vérifier ce numéro… ».

**Plafonds (serveur, `lib/phone/verification.ts`).** Par COUPLE compte + numéro : 3 envois / heure, 5 / jour, 60 s entre deux envois (un tiers ne peut donc pas épuiser le plafond du porteur d'un numéro) ; par appareil (identifiant d'installation aléatoire) : 5 / jour ; par compte : 5 / jour ; par adresse IP (`x-forwarded-for` de Vercel, première adresse, hachée) : 10 / jour ; **global** : seuil de 200 autorisations / jour tous comptes confondus (`PHONE_GLOBAL_DAILY_LIMIT` pour changer) : au-delà, une alerte par jour (journal `phone_global_daily_limit_reached` + `phoneSendLimits/g_<jour>.alertedAt`) et seuls les comptes créés depuis moins de 24 h sont refusés. Dépassement : 429 + `Retry-After`. Compteurs dans `phoneSendLimits` (réservée au serveur, 24 h, empreintes HMAC-SHA256 avec `PHONE_HASH_SECRET`, aucun numéro ni IP en clair ; sans le secret sur un déploiement : 503). `/confirm` exige un envoi autorisé dans les 24 h pour ce compte et ce numéro. Les autorisations `u_<uid>` sont effacées à la suppression du compte (`lib/account/deleteAccount.ts`) ; les autres compteurs expirent seuls (règle de durée de vie Firestore sur `expiresAt` à activer dans la console).

**Limite assumée (décision de Fayssal attendue).** Le serveur autorise mais n'envoie pas : un client malveillant qui appellerait directement l'API Firebase (clé publique de l'appli) contournerait ces plafonds, y compris le plafond global. Aucune fonction bloquante n'est en place. Parades à régler dans la console : liste des régions SMS limitée aux pays ci-dessus ; quota quotidien de SMS et alertes de budget Blaze ; attestation de l'appli (Play Integrity / reCAPTCHA, empreintes SHA-1 et SHA-256 déclarées) ; surveillance des envois dans la console Authentication. Une vraie parade serait une fonction de blocage Firebase (`beforePhoneSMSSend`) qui refuse tout envoi non autorisé par ce serveur : non faite, à décider.

**Garde-fou de configuration.** Au lancement, le projet de `google-services.json` (module natif des SMS) doit être celui de `EXPO_PUBLIC_FIREBASE_PROJECT_ID` ; sinon « Configuration refusée » (`src/nativeFirebaseGuard.ts`).

**Repli si le rattachement JavaScript échoue sur appareil** (théoriquement sans objet, à confirmer sur téléphone) : faire passer la session de l'appli par le module natif (`@react-native-firebase/auth` : connexion native, puis `linkWithCredential` natif). C'est un changement de la session de toute l'appli (aujourd'hui SDK JavaScript, D-018) : à ne décider qu'après un échec constaté.

**Compilation.** Android : le plugin `@react-native-firebase/app` copie `google-services.json` (variable EAS `GOOGLE_SERVICES_JSON`, désormais OBLIGATOIRE pour compiler). iOS : exige `GOOGLE_SERVICE_INFO_PLIST` (variable EAS de type fichier) ET des frameworks dynamiques (`expo-build-properties`, `ios.useFrameworks: "dynamic"`, Firebase Apple SDK 13+ via SPM) : cette dépendance n'est pas ajoutée dans ce lot (accord requis) ; la compilation iOS n'est donc pas prête. Expo Go ne convient pas (module natif). Versions : `@react-native-firebase/app` et `/auth` 27.2.0 (exactes).

## Règles de l'appli

- Le serveur est la source de vérité : aucune logique de prix, de paiement, de statut ni de rôle dans l'appli ; l'appli Chauffeur ne crée ni ne modifie aucun profil (`users`, `drivers`) ; l'appli Client ne crée que son propre `users/{uid}` (role client), dans la liste blanche des règles Firestore.
- Toute écriture passe par une route de izymoto.com avec `Authorization: Bearer <jeton Firebase>` ; aucun identifiant de compte dans les corps de requête.
- Liens profonds : liste blanche (`packages/shared/src/deepLinks.ts`), `bookingId` validé, chemin inconnu → accueil, jamais d'action déclenchée.
