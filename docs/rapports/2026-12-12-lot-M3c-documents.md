# Rapport — lot M3c : documents du chauffeur dans l'appli (2026-12-13)

**Verdict : TERMINÉ — VALIDÉ AVEC RÉSERVES (vérifications sur appareil).**
Branche `lot/M3c-documents` (base e75529d = `lot/M3d-en-route`), commits locaux non poussés :
a2ea240, 7ff6c21, cba89f8, e903566 (implémentation), 5f178f2 (effacement des fichiers temporaires),
be3e9dc (tests QA), 463603c (aller-retour sécurité 1), b05a4d2 (aller-retour sécurité 2).
Plan : `docs/plans/2026-12-12-lot-M3c-documents.md`.

## Ce qui est livré
- Écran « Mes documents » pour les comptes **actifs et en attente** (`canManageDocuments`) ; `blocked` exclu ; aucun écran de course ouvert aux comptes en attente.
- Dépôt par photo, galerie ou PDF via les routes M3a existantes (URL signée PUT, finalisation, DELETE en attente, lecture 5 min). **Serveur, règles, webhook, paiement, middleware, auth : diff vide** (vérifié par le chef : `git diff e75529d -- app lib firestore.rules storage.rules middleware.js` = 0 ligne).
- Photo **toujours ré-encodée en JPEG** (expo-image-manipulator) : métadonnées EXIF/GPS non recopiées ; ≤ 10 Mo en deux passes.
- Compte actif : document validé ni remplaçable ni supprimable (le serveur répond aussi 409 `DOC_LOCKED`) ; type manquant déposable.
- Fichiers temporaires effacés après chaque envoi (réussi ou non), au refus local et à la récupération Android, **uniquement dans le cache de l'appli** (`isInAppCache`) — accord de Fayssal du 2026-12-13, ligne sous D-023.
- Aperçu d'image **en mémoire** (data URI, `Cache-Control: no-store`), libéré à la fermeture ; plus de cache disque Fresco.
- URL signées acceptées seulement vers `https://storage.googleapis.com/<bucket configuré>/`, sans traversée ni encodage détourné.
- Permissions : seule `CAMERA` ajoutée ; bloquées : RECORD_AUDIO, READ_MEDIA_IMAGES/VIDEO/VISUAL_USER_SELECTED, READ/WRITE_EXTERNAL_STORAGE, ACCESS_BACKGROUND_LOCATION.

## Dépendances
expo-image-picker 58.0.10, expo-image-manipulator 58.0.16, expo-document-picker 58.0.5 (+ expo-image-loader 58.0.3 transitive), expo-file-system ~58.0.16 (déjà transitive d'expo ; effacement des temporaires seulement). Aucune autre.

## Vérifications
- Mobile : typecheck propre, **771 tests verts** (26 fichiers ; 680 au départ). Racine : `npx tsc --noEmit` propre. Suite émulateur non relancée (aucun fichier serveur modifié).
- `expo prebuild` hors dépôt : manifeste conforme (permissions ci-dessus). `expo-doctor` 19/20 (échec antérieur au lot : versions expo / react-native / expo-router / react-native-screens).
- Sécurité : VALIDÉ AVEC RÉSERVES puis 2 allers-retours corrigés (1 moyenne : aperçu en cache disque Android ; 5 basses). QA : VALIDÉ AVEC RÉSERVES, aucun bug applicatif.

## Réserves — à vérifier sur appareil (porte 2)
1. En attente : « Compléter mes documents », dépôt photo / galerie / PDF, « Reçu le… », remplacer, supprimer. Actif : « Validé », requête forcée = message 409.
2. `exiftool` sur la copie reçue par l'admin : aucune balise GPS ; orientation correcte.
3. PDF > 10 Mo refusé sans réseau ; faux PDF refusé ; 21e dépôt = message de quota.
4. « Voir » : aperçu image, PDF après avertissement, lien mort après 5 min ; `adb shell run-as <package> ls cache` : ni `image_cache` ni `http-cache` avec le document ; plus de `ImageManipulator/`, `ImagePicker/`, `DocumentPicker/` après un dépôt.
5. Caméra refusée : message + « Ouvrir les réglages ». APK : `aapt dump permissions` → seule `CAMERA` ajoutée.
6. Récupération Android après destruction de l'écran pendant la caméra. iOS : copie éventuelle dans `tmp/` et équivalence `/var` / `/private/var`.
7. `EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET` (EAS) doit être égal au bucket du serveur, sinon tout dépôt est refusé.
8. **Nouvelle compilation native obligatoire.**

## Arbitrages laissés à Fayssal
- PDF ouvert dans le navigateur (peut finir dans Téléchargements) : conservé avec avertissement ; alternative = aperçu PDF dans l'appli (nouvelle librairie).
- Hors lot serveur : un chauffeur `blocked` lit encore ses propres documents via l'API (conforme à « Les siens »).
- Profil modifiable et état « refusé » par document : lot à part, plus tard (décision de Fayssal du 2026-12-13).

## Nettoyage pour Fayssal
`mobile/node_modules.broken-m3c` (dépôt principal, ancien node_modules abîmé par un `expo install` en EPERM, réparé par `npm ci`) ; scratchpad : `ci`, `pb`, `pb2`, `pb4`, `pb5`, `pb6`, `pk`, `export`.
