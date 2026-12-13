# Lot M3c — Documents du chauffeur dans l'appli

Date : 2026-12-12 · Statut : **plan technique, porte 1 donnée (D-020, D-023)** · Classement : **SENSIBLE** (pièces d'identité, RIB)
Base : `lot/M3d-en-route` (figée, e75529d) · Branche : `lot/M3c-documents`
Agents : `mobile-expo` (tout le lot), puis `securite-reviewer` et `qa-tests`. Aucun changement serveur attendu.

## 0. Arbitrages (mode autonome)
- Décidé par le chef : garde d'accès inchangé (les `pending` entrent déjà dans l'appli, écran d'attente et profil) ; ajout d'un écran « Mes documents » pour `active` et `pending` ; états affichés : à déposer / reçu (en vérification) / validé.
- **Hors lot, en attente de Fayssal** : `expo-file-system` (hors liste D-023, pour vider le cache après envoi — sans accord, les fichiers temporaires restent dans le cache privé de l'appli, non sauvegardé) ; partie « profil modifiable » de la feuille de route (nécessite une route serveur, sous-lot à cadrer ; IBAN non modifiable) ; état « refusé » par document (modèle inexistant, lot dédié) ; étiquettes stores (RIB) et politique de confidentialité.

## 1. Constat
- `POST /api/driver/documents/upload-url` → `{ uploadId, url, method: "PUT", headers, expiresAt }` ; en-têtes signés `Content-Type` et `x-goog-content-length-range: 1,10485760` ; quota 20/h ; `pending` ou `active` ; 409 `DOC_LOCKED` si actif et document existant (`lib/drivers/documentsServer.ts`).
- `POST finalize` (octets magiques JPEG/PNG/HEIC/PDF, copie dans `drivers/{uid}/`, `documents.{kind}` = `{ path, filename, uploadedAt, contentType, size }`) ; `DELETE` (pending seulement) ; `GET {kind}` (URL signée 5 min, image `inline`, PDF `attachment`).
- 6 types dont 5 obligatoires, 10 Mo max (`lib/drivers/documents.ts`) ; erreurs `{ error, code }`.
- Lecture de sa fiche `drivers/{uid}` autorisée ; aucun accès client à Storage.
- Référence web : `lib/firebase/drivers.ts` (`uploadDriverDocument`, `deleteDriverDocument`, `getDriverDocumentUrl`).
- Appli : `resolveDriverGate` sépare déjà `pending` ; `apiClient` ne gère que POST/GET (force POST) ; `subscribeDriver` ne remonte que `status` et `availability`.

## 2. Accès
- `_layout.tsx` : `Stack.Protected guard={active || pending}` avec `documents` (« Mes documents ») ; `blocked` exclu.
- `attente.tsx` (pending) : « Compléter mes documents » + « n sur 5 documents obligatoires reçus ». `profil.tsx` et `index.tsx` (actif) : bouton « Mes documents ».
- Pending : ni pool, ni course, ni push, ni lien différé (test du garde). Liste blanche des liens profonds inchangée.

## 3. Écran « Mes documents » (`apps/chauffeur/app/documents.tsx`)
- Écoute `subscribeDriverDocuments(uid)` (dans `liveData.ts`), ouverte seulement sur l'écran ; `hydrateDriverDocuments` pure : `filename`, `uploadedAt`, `contentType`, seulement si `path` est une chaîne ; `path` jamais affiché.
- `documentRows(documents, status)` pure : manquant « À déposer » ; pending + présent « Reçu le JJ/MM/AAAA — en cours de vérification » (voir, remplacer, supprimer) ; active + présent « Validé » (voir ; « Contactez Izymoto pour remplacer un document validé. ») ; `motoPhoto` optionnel ; un actif peut déposer un type manquant.
- Source : « Prendre une photo », « Choisir dans la galerie », « Choisir un PDF » (pas de PDF pour `motoPhoto`).
- Photo (`apps/chauffeur/src/documentPicking.ts`, seul fichier natif) : `launchCameraAsync` / `launchImageLibraryAsync` `{ mediaTypes: ["images"], allowsEditing: false, quality: 1, exif: false, base64: false }` ; permission caméra demandée, refus → message + « Ouvrir les réglages » ; Android `getPendingResultAsync`. Puis **toujours** `expo-image-manipulator` : côté long ≤ 2000 px (`resizeTarget`, jamais d'agrandissement), JPEG qualité 0,7 (API contextuelle SDK 58, vérifier la signature) ; le ré-encodage supprime l'EXIF dont le GPS (contrôle au critère 4). Résultat `image/jpeg`, nom `{kind}.jpg`.
- PDF : `getDocumentAsync({ type: "application/pdf", copyToCacheDirectory: true, multiple: false })`.
- Avant envoi (`checkLocalFile`) : `image/jpeg` ou `application/pdf`, 1 octet à 10 Mo mesuré sur le Blob ; photo trop lourde → un second passage 1600 px / 0,5 puis erreur ; PDF trop lourd → message **sans appel serveur**.
- Envoi (`uploadDocument`, `fetch` injectable) : Blob du fichier local → `upload-url { kind, contentType, size }` → `isAllowedUploadUrl` (https, `storage.googleapis.com` seulement) → `PUT` avec **seulement** `Content-Type` (égal au type demandé) et `x-goog-content-length-range` repris tels quels, jamais `Authorization` → `finalize { uploadId, kind, filename }` → `blob.close()`. Aucun nouvel essai automatique d'`upload-url`.
- Erreurs (`documentErrorMessage`, pure) : `DOC_LOCKED` « Contactez Izymoto pour remplacer un document validé. » ; 429 « Trop de dépôts demandés. Réessayez dans une heure. » ; types « Format non accepté (photo ou PDF). » ; taille « Fichier vide ou trop volumineux (10 Mo maximum). » ; `UPLOAD_NOT_FOUND` / `INVALID_UPLOAD` « Envoi expiré, recommencez. » ; `UPLOAD_BUSY` « Réessayez dans un instant. » ; `UPLOAD_ALREADY_USED` = succès ; `DRIVER_NOT_ALLOWED` / `NO_DRIVER` « Votre compte ne permet pas de déposer de document. » ; PUT en échec « Échec de l'envoi du fichier. Réessayez. » ; 401 session expirée ; jamais de texte brut.
- Consultation : `GET` au toucher, URL jamais conservée ; image en aperçu modal (`cache: "reload"`) ; PDF via `Linking.openURL` après « Le PDF sera téléchargé sur votre téléphone. ».
- Suppression (pending) : confirmation puis `DELETE { kind }`.
- Un seul dépôt à la fois par type ; indicateur « Envoi… ».

## 4. Client API partagé
- `apiClient.ts` : méthodes `POST | GET | DELETE`, `apiRequest(baseUrl, method, path, idToken, body?)` (GET sans corps ni `Content-Type`) ; `apiPost` et la validation du chemin inchangés.
- `driverApi.ts` : `requestUploadUrl`, `finalizeDocument`, `deleteDocument`, `getDocumentReadUrl`, `uploadDocument`.
- `packages/shared/src/documents.ts` (pur) : miroir `DOC_KINDS`, `REQUIRED_DOCS`, `DOC_LABELS`, `MAX_DOC_BYTES` + fonctions des § 3.

## 5. Permissions, confidentialité, cache
- Plugins : `["expo-image-picker", { cameraPermission: "Izymoto Chauffeur utilise l'appareil photo pour photographier vos documents (permis, carte grise, assurance…) et les transmettre à Izymoto pour la validation de votre compte.", photosPermission: "Izymoto Chauffeur accède à vos photos pour que vous choisissiez l'image d'un de vos documents.", microphonePermission: false }]`, `expo-document-picker` sans iCloud.
- Android `blockedPermissions` += `RECORD_AUDIO`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE` (sélecteur de photos système) ; seule `CAMERA` ajoutée.
- Manifeste de confidentialité iOS : `NSPrivacyCollectedDataTypePhotosorVideos`, `NSPrivacyCollectedDataTypeOtherUserContent` (liés, sans pistage, `AppFunctionality`).
- Aucun stockage persistant ; fichiers temporaires dans le cache privé (voir § 0).

## 6. Dépendances et serveur
- `npx expo install expo-image-picker expo-image-manipulator expo-document-picker` (autorisées D-023) ; `expo-doctor` OK. Nouvelle compilation native obligatoire.
- Serveur : **aucune modification** ; tout écart = point d'arrêt.

## 7. Tests
- `packages/shared/tests/documents.test.ts` : miroir comparé à `lib/drivers/documents.ts` ; `documentRows` ; `hydrateDriverDocuments` (données hostiles) ; `resizeTarget` ; `checkLocalFile` (0, 10 Mo, 10 Mo + 1, HEIC refusé) ; `uploadHeaders` ; `isAllowedUploadUrl` (http, autre hôte, `storage.googleapis.com.evil`) ; `documentErrorMessage` (tous codes).
- `uploadDocument` avec `fetch` simulé : ordre des appels, pas de nouvel essai, pas d'`Authorization` sur le PUT, arrêt avant appel si trop lourd, `UPLOAD_ALREADY_USED` = succès.
- `apiClient` : GET/DELETE. `driverGate` : pending sans pool ni course. `appConfig.test.ts` : plugins, textes, permissions bloquées, manifeste.

## 8. Découpage
1. M3c-1 logique partagée + tests. 2. M3c-2 dépendances + configuration + tests. 3. M3c-3 écrans. 4. README, QA, relecture, rapport, journal, ligne sous D-023.

## 9. Critères d'acceptation (émulateur + Android staging)
1. Suites `mobile/` et `tests/` vertes, types OK, `expo-doctor` OK ; `git diff` vide sur `app/api/**`, `lib/drivers/**`, `firestore.rules`, `storage.rules`.
2. Pending : « Compléter mes documents », photo, galerie et PDF déposés, « Reçu le… », remplacement et suppression ; aucun écran de course.
3. Actif : « Validé », ni remplacer ni supprimer ; requête forcée → 409 et message ; type manquant déposable.
4. JPEG ≤ 10 Mo ; photo prise avec localisation : aucune balise GPS (`exiftool` sur la copie admin) ; orientation correcte.
5. PDF > 10 Mo refusé avant appel ; faux PDF refusé avec message ; 21e dépôt dans l'heure → message de quota.
6. « Voir » : image affichée ; PDF après avertissement ; lien mort après 5 min.
7. Permission caméra refusée : message + réglages ; textes en français ; APK : `CAMERA` seule nouvelle permission.
8. Chauffeur `blocked` : pas d'accès à l'écran.
