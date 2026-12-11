# Cadrage — lot M3 « Appli Chauffeur v1 »

Date : 2026-12-09 · Statut : **décisions de porte 1 prises par Fayssal le 2026-12-09 (D-020) — voir « Décisions prises » en fin de document, qui prévalent sur la « Solution » ci-dessous ; cadrages détaillés de M3a et du lot « jetons push » à soumettre** · Classement : **SENSIBLE** (statut de course, coordonnées du passager, documents d'identité et RIB) · Branche : `lot/M3-appli-chauffeur` · Plan parent : `docs/plans/2026-10-13-applis-mobiles.md` (ligne 52, D-015) · Socle : lot M1b (D-018).

Prérequis : M1b validé en porte 2 et fusionné (la recette sur appareil de M1b — TestFlight, APK, notifications — n'est pas attestée dans le dépôt : `docs/rapports/2026-12-08-lot-M1b-socle-expo.md`, « À vérifier sur appareil »). Le M3 en dépend.

---

## Constat

**Ce qui existe côté serveur (tout est déjà appelable depuis l'appli)**

| Fonction M3 | Existant | Jeton Bearer | Manque côté serveur |
|---|---|---|---|
| Accepter / démarrer / terminer / libérer | `POST /api/rides/{accept\|start\|complete\|release}` `{ bookingId, reason? }` (`app/api/rides/[action]/route.ts:8-25`, logique `lib/rides/actions.ts:33-140` : transaction, `auditLogs`, D-003, motif obligatoire pour libérer, l. 96-97) | Oui (`requireAuth`, `lib/firebase/admin-server.ts:101-106`) | Rien |
| En service / hors service | **Aucune route** : le web écrit lui-même `drivers/{uid}.availability` (`lib/firebase/drivers.ts:238-246`), autorisé par `firestore.rules:152-162` (`online`/`offline` seulement) | — | Rien, sauf si décision 1 = option route |
| Pool temps réel | Lecture directe de `ridePool` en temps réel (`lib/firebase/dispatch.ts:64-77`, `onSnapshot`, tri `createdAt`) ; règle `firestore.rules:210-213` : admin ou chauffeur validé **en service** ; aucune donnée perso (liste blanche `lib/rides/pool.ts:89-104`) | — (règles) | Rien |
| Mes courses | En cours : `bookings` où `driverId == uid` et statut `assigned`/`in_progress` (`dispatch.ts:102-120`, règle `firestore.rules:176-180`, index `firestore.indexes.json`) ; historique `driverRides/{uid}/rides` (`dispatch.ts:122-140`, règle l. 217-220) | — (règles) | Rien |
| Notification « nouvelle course » | `notifyRideAvailable` (`lib/push/events.ts:87-108`) : chauffeurs `active` + `online`, sauf passager, même téléphone et chauffeur qui libère ; `data = {type:"ride_available", bookingId}` ; envoi `sound: "default"`, `priority: "high"`, sans `channelId` ni durée de vie (`lib/push/send.ts:74`) | — | Rien (D-017) |
| Photo des documents | Le web dépose directement dans Storage `drivers/{uid}/{kind}_{ts}_{nom}` puis écrit `documents.{kind} = {url, path, filename, uploadedAt}` (`lib/firebase/drivers.ts:248-285`) ; `storage.rules:24-33, 45-54` : JPEG/PNG/HEIC/PDF ≤ 10 Mo, dépôt si fiche `pending` ou `active`, suppression si `pending` ; `firestore.rules:51-67` (chemin sous `drivers/<uid>/`) | — (règles) | Rien, sauf si décision 2 = option route |

**Côté appli (M1b)**
- `app/index.tsx` et `app/course/[bookingId].tsx` sont des écrans d'attente. La notification « nouvelle course » mène déjà à `/course/{id}` (`packages/shared/src/deepLinks.ts:75-80`).
- La situation du chauffeur est lue **une seule fois**, au lancement (`src/session.tsx:45`) : une suspension par l'admin n'est pas vue avant le prochain lancement.
- L'appareil n'est enregistré pour les notifications qu'au moment de la connexion (`app/_layout.tsx:30-50`), pas au retour au premier plan : la parade du lot 2.3 (« détournement de jeton », rapport 2.3 l. 25) n'est pas en place.
- Canal Android unique `default` (`packages/shared/src/push.ts:44-50`), qui correspond à l'envoi serveur sans `channelId`.
- `expo-updates` est actif sans signature (`apps/chauffeur/app.config.ts:43-45`, pas de `codeSigningCertificate`) : réserve du rapport M1b, « à activer avant M3 ».
- `EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET` est lu (`packages/shared/src/config.ts:8`) mais absent de `REQUIRED_FOR_PRODUCTION` (`app.config.ts:17-26`).
- Le SDK Firebase de l'appli n'utilise pas encore Storage. `expo-image-picker` n'est pas installé.

**Adresses** : les réservations ne stockent que le texte `depart` / `arrivee`, pas de coordonnées (`originLat` n'existe que dans le devis côté client, `lib/pricing/quote.ts:173`). La navigation part donc d'une adresse texte.

**Points préexistants relevés (hors M3, à signaler)**
- Les documents sont exposés par une URL de téléchargement Firebase à jeton (`getDownloadURL`, `drivers.ts:265`), lisible par quiconque obtient l'URL, en contournant les règles. L'admin s'en sert (`app/admin/chauffeurs/[uid]/page.tsx:364`).
- Un chauffeur `active` peut remplacer un document déjà validé sans nouvelle vérification par l'admin.
- `storage.rules:3` : « Aucun bucket en prod au 2026-10-11 ». On ne sait pas si le bucket existe aujourd'hui en production ni si les règles Storage y sont déployées : **à vérifier**.

---

## Solution

Un seul lot appli, confié à `mobile-expo`, **sans modification de `firestore.rules` ni de `storage.rules`** (D-006 non concerné), ni des routes, si les options recommandées sont retenues. Si Fayssal choisit l'option « route serveur » aux décisions 1 ou 2, un sous-lot **M3a serveur** (`lot/M3a-serveur-chauffeur`, `dev-fullstack`) passe d'abord.

**1. En service / hors service** (décision 1)
- Interrupteur sur l'accueil, qui écrit `availability` (+ `updatedAt`) comme le web.
- La fiche `drivers/{uid}` est écoutée en temps réel : suspension, refus ou passage hors service par l'admin pris en compte en quelques secondes (retour à l'écran « Votre compte »).
- Hors service : l'écoute du pool est arrêtée **avant** l'écriture, pour éviter un refus de permission. Un refus éventuel affiche « Passez en service pour voir les courses », jamais l'erreur brute.

**2. Pool temps réel**
- Même requête que le web (`ridePool`, tri `createdAt` décroissant), seulement si le compte est `active` et `online`.
- Écoute relancée au retour au premier plan.
- Cartes : zones, date, distance, prix, part chauffeur, priorité. Aucune autre donnée n'est lue.

**3. Détail de course et actions**
- `/course/{id}` lit `bookings/{id}` si la course est la mienne (en cours), sinon `ridePool/{id}` ; à défaut : « Cette course n'est plus disponible ».
- Accepter, démarrer, terminer et libérer passent par `apiPost` (`packages/shared/src/apiClient.ts`) vers `/api/rides/*`.
- Chaque action demande une confirmation explicite. Ouvrir une notification ou un lien ne déclenche jamais d'action (D-018).
- Libération : motif obligatoire (500 caractères au plus). Les messages d'erreur du serveur sont affichés tels quels (`ALREADY_TAKEN`, `DRIVER_OFFLINE`, `OWN_RIDE`…).
- Les boutons suivent le web : « Démarrer » et « Libérer » si `assigned`, « Terminer » si `in_progress`.

**4. Mes courses** : en cours (réservation complète : adresse, téléphone avec lien `tel:` comme le web) et historique `driverRides` (zones, date, statut, gains), fusionnés comme `subscribeDriverRides`.

**5. Waze / Google Maps**
- Bouton « Itinéraire » pendant la course seulement : départ si `assigned`, arrivée si `in_progress`.
- Liens universels `https://waze.com/ul?q=<adresse>&navigate=yes` et `https://www.google.com/maps/dir/?api=1&destination=<adresse>&travelmode=driving`. L'appli s'ouvre si elle est installée, le site sinon. Pas de `LSApplicationQueriesSchemes` nécessaire.
- Adresse encodée (`encodeURIComponent`) ; fonctions de construction pures, testées.

**6. Notifications**
- Réenregistrement de l'appareil au lancement **et** à chaque retour au premier plan (`AppState`), ainsi qu'au changement de jeton (`addPushTokenListener`) : parade du lot 2.3.
- Notification reçue appli ouverte : bannière (comportement actuel) et pool déjà à jour.
- Toucher la notification : `/course/{id}`. Une course déjà prise affiche « plus disponible ».

**7. Photo des documents** (décisions 2 à 4 et 6)
- Écran « Mes documents » : les 6 types de `DOC_LABELS`, état reçu / manquant.
- Prise de vue (appareil photo) ou choix dans la galerie avec `expo-image-picker`, `exif: false`.
- Puis `expo-image-manipulator` : côté le plus long 2000 px, JPEG qualité 0,7. Résultat : `image/jpeg`, moins de 10 Mo, métadonnées (dont la position GPS) retirées.
- Envoi `uploadBytes` (SDK `firebase/storage`, blob issu de `fetch(uri)`) au nom `{kind}_{Date.now()}_{kind}.jpg`, vérifié par la même expression que `storage.rules:25`. Puis mise à jour `documents.{kind}` au format du web (`url`, `path`, `filename`, `uploadedAt`), pour que l'écran admin reste compatible.
- Permissions (plugin `expo-image-picker`), textes en français :
  - iOS appareil photo : « Izymoto Chauffeur utilise l'appareil photo pour photographier vos documents (permis, carte grise, assurance…) et les transmettre à Izymoto pour la validation de votre compte. »
  - iOS photos : « Izymoto Chauffeur accède à vos photos pour que vous choisissiez l'image d'un de vos documents. »
  - Micro désactivé (`microphonePermission: false`). Android : `CAMERA` seulement ; galerie par le sélecteur système. `READ_MEDIA_IMAGES` et `READ_EXTERNAL_STORAGE` bloqués (`android.blockedPermissions`), à vérifier dans le manifeste compilé.
- Refus de permission : explication et bouton « Ouvrir les réglages ».
- Manifeste de confidentialité iOS : ajouter « Photos ou vidéos » (fonctionnement de l'appli, lié au compte).
- `EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET` ajouté aux variables exigées en production.

**8. Signature des mises à jour `expo-updates`** (décision 5)
- `codeSigningCertificate` et `codeSigningMetadata` (`rsa-v1_5-sha256`) dans `app.config.ts`. Le certificat public est dans le dépôt ; la clé privée est générée et conservée par Fayssal, hors du dépôt.
- Nécessite une nouvelle compilation native : à faire **avant** la première compilation M3 envoyée sur TestFlight.

**9. Dépendances nouvelles** : `expo-image-picker`, `expo-image-manipulator` (versions alignées sur le SDK Expo 58). Aucune autre.

**Agents** : `mobile-expo` implémente ; `securite-reviewer` et `qa-tests` relisent systématiquement (SENSIBLE). `dev-fullstack` seulement si M3a.

---

## Critères d'acceptation

**Sur appareil réel** (iPhone TestFlight `production` et APK `preview`, compte chauffeur de test)
1. « En service » → `drivers/{uid}.availability = online`, visible aussi sur `/chauffeur`. « Hors service » → pool vide, aucune erreur brute.
2. Une course de test payée apparaît dans le pool de l'appli en moins de 5 s, sans rafraîchir, avec les zones seulement (ni nom, ni adresse, ni téléphone).
3. Notification « nouvelle course » reçue appli fermée, en arrière-plan et au premier plan, sur iPhone et Android. Le toucher ouvre la course ; une course déjà prise affiche « plus disponible ».
4. Deux téléphones acceptent la même course : un seul réussit, l'autre affiche « Cette course a déjà été acceptée. »
5. Après acceptation : adresse et téléphone affichés. « Itinéraire » ouvre Waze, puis Google Maps (appli ou site), sur le départ ; après « Démarrer », sur l'arrivée.
6. Démarrer, terminer, libérer (motif exigé) : statut à jour sur le web chauffeur et admin, entrée `auditLogs`, notification client (existante).
7. Course terminée : elle reste dans « Mes courses » avec zones et gains, sans adresse ni téléphone.
8. Suspension du chauffeur par l'admin pendant que l'appli est ouverte : écran « Votre compte » en moins de 10 s, pool fermé.
9. Photo d'un document : fichier JPEG < 10 Mo sous `drivers/<uid>/`, sans métadonnées de position, lisible dans la fiche admin. Refus de permission géré. Textes de permission en français visibles.
10. Retour au premier plan : `lastSeenAt` de l'appareil mis à jour (`pushDevices`).
11. Compilation signée : une mise à jour non signée (ou signée avec une autre clé) publiée sur le canal `preview` est refusée par l'appli.

**Par tests et relecture**
12. Vitest `mobile/` : constructeurs d'URL d'itinéraire (encodage, adresse vide refusée), nom de fichier conforme à l'expression de `storage.rules`, actions proposées selon le statut, lecture des notifications (existant). `tests/api/rides.test.ts` et `tests/rules/storage.test.ts` restent verts.
13. Aucune modification de `firestore.rules`, `storage.rules`, routes ou middleware. Seules écritures client : `drivers/{uid}` (`availability`, `documents.{kind}`, `updatedAt`) et `drivers/<uid>/` dans Storage (vérifié par `securite-reviewer`).
14. `npx tsc --noEmit` racine, `npm test`, job CI `mobile` et `expo-doctor` verts. Aucun secret dans `app.config` ni dans le paquet compilé.

---

## Hors périmètre

Position en arrière-plan, statut `on_the_way` et suivi client (M3b). Appli Client (M4). Fiches et revue des stores (M5). Paiement dans l'appli. Inscription chauffeur et création de fiche (reste web, D-018). Envoi de PDF depuis l'appli (décision 6). Limitation de débit et App Check sur `/api/rides/*` (réserve 2.1). URL de documents à jeton et revalidation des documents remplacés (lot dédié proposé).

---

## Actions hors code de Fayssal

1. Générer la paire de clés de signature `expo-updates` (`npx expo-updates codesigning:generate`), conserver la clé privée hors du dépôt (gestionnaire de mots de passe) ; double authentification et membres minimaux sur l'organisation Expo IZYMOTO.
2. Vérifier que le bucket Storage existe en production, que `storage.rules` y est déployé et que le rôle « Firebase Rules Firestore Service Agent » est accordé (`storage.rules:6-7`). Ajouter `EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET` aux variables EAS.
3. Fournir un compte chauffeur de test en production (ou staging pour `preview`) et un second téléphone pour le critère 4.
4. Faire compléter la politique de confidentialité : photos de documents envoyées depuis l'appli ; adresse du passager transmise à Waze / Google au toucher d'« Itinéraire ».

---

## Décisions prises (porte 1, 2026-12-09, D-020)

| # | Choix de Fayssal | Conséquence sur le lot |
|---|---|---|
| 1 | Route serveur pour en service / hors service | Sous-lot **M3a** (`dev-fullstack`, `lot/M3a-serveur-chauffeur`) avant l'appli : `POST /api/driver/availability` journalisée. À trancher au cadrage M3a : retirer ou non l'écriture directe de `availability` dans `firestore.rules` (et passer le web sur la route) — modification des règles, accord explicite requis. |
| 2 | Route serveur pour les documents | M3a : route de dépôt (vérification type/taille côté serveur, écriture Storage + `documents.{kind}` par le serveur). Occasion de remplacer l'URL à jeton par une lecture via route admin (à cadrer). |
| 3 | Chauffeurs `active` et `pending` | Inchangé (§7). |
| 4 | Remplacement bloqué pour un chauffeur `active` | Refus **côté serveur** dans la route M3a (pas seulement dans l'appli) ; message « Contactez Izymoto pour remplacer un document validé ». |
| 5 | Signature `expo-updates` plus tard | §8 et critère 11 sortis du lot. Réserve maintenue : double authentification et membres minimaux sur l'organisation Expo. |
| 6 | Photos et PDF | Ajout de `expo-document-picker` (PDF ≤ 10 Mo, envoyé tel quel) ; critère 9 étendu aux PDF. |
| 7 | Lot dédié « propriété des jetons push » | Lot serveur avant M3 (`dev-fullstack`, SENSIBLE), cadrage à rédiger ; la parade de réenregistrement au premier plan reste dans M3. |
| 8 | Branche depuis `main` | Après fusion de M1a/M1b. |

**Ordre** : fusion M1a/M1b → lot jetons push + M3a (serveur, parallélisables) → M3 (appli).

## Options présentées (pour mémoire)

1. **En service / hors service** : écriture directe de `availability`, comme le web (recommandé : déjà autorisée et testée par les règles, D-001 ne la classe pas parmi les écritures sensibles ; écart avec la fiche de l'agent `mobile-expo`, « toute écriture sensible par une route », à acter) — ou route `POST /api/driver/availability` avec journal d'audit (sous-lot M3a).
2. **Envoi des documents** : dépôt direct dans Storage et fiche Firestore, comme le web (recommandé : règles en place, aucune modification serveur) — ou route serveur de dépôt (M3a, plus lourd, permettrait de supprimer l'URL à jeton).
3. **Qui peut envoyer ses documents depuis l'appli** : chauffeurs `active` et `pending` (recommandé : « Compléter mes documents » depuis l'écran d'attente ; l'appli ne crée toujours aucune fiche, D-018) — ou `active` seulement.
4. **Remplacement d'un document validé par un chauffeur actif** : comme sur le web, sans revalidation, risque acté et lot dédié ensuite (recommandé) — ou bloqué dans l'appli dès M3.
5. **Signature `expo-updates`** : activée dans M3, avant la première compilation M3 (recommandé : sans elle, toute personne ayant accès au projet Expo peut pousser du code dans l'appli des chauffeurs) — ou plus tard (nouvelle compilation native de toute façon nécessaire).
6. **Format des documents** : photos seulement, JPEG compressé ; les PDF (souvent le RIB) restent sur le web (recommandé) — ou ajouter `expo-document-picker`.
7. **Risque « détournement de jeton » du lot 2.3** : accepté, avec la parade du réenregistrement au premier plan livrée en M3 (recommandé ; non encore acté dans DECISIONS.md).
8. **Base de branche** : `lot/M3-appli-chauffeur` créée depuis `main` après la fusion de M1a/M1b (recommandé) — ou empilée sur `lot/M1b-socle-expo`.
