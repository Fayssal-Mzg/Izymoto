# Cadrage — sous-lot M3a « routes serveur chauffeur »

Date : 2026-12-09 · Statut : **validé par Fayssal (porte 1, 2026-12-10, options recommandées retenues — D-021), y compris la modification des règles** · Classement : **SENSIBLE** (documents d'identité et RIB, règles Firestore et Storage, journal d'audit) · Branche : `lot/M3a-serveur-chauffeur`, créée depuis `main` · Décision de référence : D-020 · Plan parent : `docs/plans/2026-12-09-lot-M3-appli-chauffeur.md` (décisions 1, 2 et 4).

Agents : `dev-fullstack` implémente ; `securite-reviewer` et `qa-tests` relisent systématiquement. Ordre (D-020) : en parallèle du lot « jetons push », avant M3 (appli).

---

## Constat

**En service / hors service**
- Aucune route. Le web écrit lui-même `availability` + `updatedAt` (`lib/firebase/drivers.ts:238-246`), depuis `app/chauffeur/page.tsx:51` et `app/chauffeur/courses/page.tsx:32`. Les règles l'autorisent pour tout statut de fiche, `online`/`offline` seulement (`firestore.rules:152-162`), sans journal.
- `availability` conditionne la lecture du pool (`firestore.rules:45-49, 210-213`), l'acceptation (`lib/rides/actions.ts:61-63`) et le ciblage de `notifyRideAvailable` (`active` + `online`, lu au moment de l'envoi, `lib/push/events.ts:98`). Démarrer et terminer ne testent pas `availability` (`actions.ts:82-90`) : passer hors service pendant une course ne bloque pas sa fin.
- L'admin force `offline` à la suspension ou au refus (`drivers.ts:332-349`, écritures client admin).
- Le web s'authentifie déjà en `Bearer` (`lib/firebase/dispatch.ts:160-162`). **Il n'existe pas de session par cookie** : `requireAuth` (`lib/firebase/admin-server.ts:101-122`) suffit pour le web et l'appli.

**Documents**
- Dépôt direct dans Storage depuis le client : `drivers/{uid}/{kind}_{ts}_{nom}`, type déduit de l'extension, puis URL à jeton (`getDownloadURL`, `drivers.ts:248-285`). Suppression côté client (`drivers.ts:287-302`). Appelant : `components/chauffeur/DocumentUploadField.tsx:50,66`, utilisé par `app/chauffeur/inscription/page.tsx:657-668` et `app/chauffeur/profil/page.tsx:295-316`.
- `storage.rules:28-54` : JPEG/PNG/HEIC/PDF ≤ 10 Mo selon le **Content-Type déclaré** (aucune vérification du contenu réel). Dépôt si fiche `pending`/`active`. Pas d'écrasement, mais un chauffeur `active` peut déposer un nouveau fichier et repointer `documents.{kind}` (`firestore.rules:51-67, 159-162`) : **le remplacement d'un document validé n'est pas bloqué**.
- L'URL à jeton est lisible par quiconque l'obtient, sans passer par les règles. L'admin l'ouvre (`app/admin/chauffeurs/[uid]/page.tsx:364`) sans journal, alors que « Qui voit quoi » exige « Admin oui, journalisé ». `url` sert aussi de témoin de présence (`drivers.ts:304-310`, `inscription/page.tsx:278`, `DocumentUploadField.tsx:91-100`, `lib/hooks/useDriver.ts:93`).
- Côté serveur, l'Admin SDK Storage est déjà utilisé (`lib/account/deleteAccount.ts:3, 154, 310`, bucket = `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`). L'émulateur Storage est déjà dans `npm test` (`package.json:11`, `tests/api/account-delete.test.ts:636-650`), mais **absent de `npm run test:api`** (`package.json:14`).
- `DOC_LABELS` (`drivers.ts:47-54`) est dans un module qui importe le SDK client : une route ne peut pas l'importer tel quel.

**Limite Vercel** : le corps d'une requête vers une fonction est limité à **4,5 Mo**, et la réponse aussi (au-delà : 413 `FUNCTION_PAYLOAD_TOO_LARGE`). Un PDF ou une photo HEIC/PNG de 10 Mo ne peut donc ni entrer ni sortir par une route.

---

## Solution

**1. `POST /api/driver/availability`** `{ availability: "online" | "offline" }`
- `requireAuth`, puis une transaction sur `drivers/{uid}`. Fiche absente → 404 `NO_DRIVER`. `online` exige `status == "active"` (sinon 403 `DRIVER_NOT_ACTIVE`). `offline` est toujours accepté (décision 5). Toute autre valeur → 400.
- Écrit `availability` + `updatedAt`, plus une entrée `auditLogs` `{ actorUid, actorRole: "driver", action: "driver.availability", details: { from, to }, at }` dans la même transaction. Si la valeur ne change pas : 200, sans écriture ni journal.
- Course en cours : passage hors service autorisé (décision 4). La course continue et `notifyRideAvailable` ne cible plus ce chauffeur. Passer en service ne renvoie aucune notification pour les courses déjà au pool.
- Fichiers : `app/api/driver/availability/route.ts` (même structure que `app/api/rides/[action]/route.ts`) et `lib/drivers/availability.ts`.

**2. Dépôt des documents en deux temps, par URL signée** (décision 1)
- `POST /api/driver/documents/upload-url` `{ kind, contentType, size }`. Vérifie : fiche `pending` ou `active` ; `kind` parmi les 6 types (liste déplacée dans un module pur `lib/drivers/documents.ts`, réimporté par `drivers.ts`) ; type parmi les 4 ; 0 < taille ≤ 10 Mo. Fiche `active` et `documents.{kind}` déjà présent → 409 `DOC_LOCKED`, « Contactez Izymoto pour remplacer un document validé. »
- Réponse : une URL signée V4 en `PUT` valable 5 minutes vers `driverUploads/{uid}/{uploadId}` (refusé aux clients par `storage.rules:65-67`). Le `Content-Type` et `x-goog-content-length-range: 1,10485760` font partie de la signature.
- `POST /api/driver/documents/finalize` `{ uploadId, kind, filename }`. Lit la taille réelle et les 16 premiers octets, puis vérifie les **octets magiques** :
  - JPEG `FF D8 FF` ;
  - PNG `89 50 4E 47 0D 0A 1A 0A` ;
  - PDF `%PDF-` ;
  - HEIC `ftyp` + marque `heic/heix/mif1/msf1`.
- Si tout est conforme : copie vers `drivers/{uid}/{kind}_{ts}_{kind}.{ext}` avec le type **détecté**, puis, en transaction (statut et verrou revérifiés), `documents.{kind} = { path, filename, uploadedAt, contentType, size }` sans `url`, plus `auditLogs` `driver.document.upload`. Fichier temporaire supprimé dans tous les cas. Chauffeur `pending` qui remplace un document : l'ancien fichier est supprimé (décision 7).
- `DELETE /api/driver/documents` `{ kind }` : fiche `pending` seulement, comme `storage.rules:53`.
- Aucune nouvelle dépendance : la détection du type est une fonction pure testée.

**3. Lecture des documents par route** (décision 2, dans M3a)
- Un fichier écrit par le serveur n'a pas de jeton de téléchargement. Garder `url` obligerait à en fabriquer un, c'est-à-dire à reproduire la faille.
- `GET /api/driver/documents/{kind}` (le chauffeur lui-même) et `GET /api/admin/drivers/{uid}/documents/{kind}` (`requireAdmin`, entrée `auditLogs` `admin.document.read`) renvoient `{ url }` signée en lecture, valable 5 minutes. Pas de flux : la réponse dépasserait 4,5 Mo.
- Web : bouton « Ouvrir » qui appelle la route (`app/admin/chauffeurs/[uid]/page.tsx:364`, `DocumentUploadField.tsx:96-100`). La présence d'un document est testée sur `path`, pas sur `url` (`drivers.ts:304-310`, `inscription/page.tsx:278`, `useDriver.ts:93`).

**4. Règles et bascule du web** (décision 3, modification de règles : D-006 et accord explicite de Fayssal)
- `firestore.rules:154-162` : `availability` et `documents` retirés des champs modifiables par le chauffeur. À la création (l. 130-150), `documents` doit être `{}` et `availability` `offline` (déjà exigé).
- `storage.rules:47-53` : plus de `create` ni de `delete` par le chauffeur. Lecture par le chauffeur et l'admin conservée.
- Web : `setDriverAvailability`, `uploadDriverDocument` et `deleteDriverDocument` (`drivers.ts:238-302`) appellent les routes avec le jeton. Les écrans `app/chauffeur/*` et `DocumentUploadField` gardent leur interface.
- Sans cette décision, le refus de remplacement de D-020 resterait contournable avec le SDK web.

---

## Critères d'acceptation

**Tests `tests/api/` (émulateurs Auth, Firestore et Storage ; ajouter `storage` à `test:api`)**
1. Disponibilité :
   - 401 sans jeton, 404 sans fiche, 400 si la valeur est invalide.
   - `online` refusé (403) pour `pending`, `suspended`, `rejected`.
   - Passage hors service accepté avec une course `assigned`, que le chauffeur peut ensuite démarrer et terminer.
   - Une entrée `auditLogs` par changement, aucune si la valeur ne change pas.
   - Après passage hors service, `notifyRideAvailable` n'envoie plus rien à ce chauffeur.
2. URL de dépôt :
   - refusée si le type de document est inconnu, si le type de fichier n'est pas autorisé, si la taille est 0 ou dépasse 10 Mo ;
   - refusée pour une fiche absente, `suspended` ou `rejected` ;
   - 409 `DOC_LOCKED` pour un chauffeur `active` dont le document existe déjà ;
   - acceptée pour un `active` à qui ce document manque, et pour un `pending`.
3. Finalisation :
   - refusée pour un faux JPEG (HTML ou exécutable avec `image/jpeg`), un fichier de plus de 10 Mo ou l'`uploadId` d'un autre compte ; le fichier temporaire est supprimé dans ces cas ;
   - en cas de succès : `documents.{kind}` contient `path` sous `drivers/{uid}/` et aucun `url` ; le type du fichier est celui détecté ; une entrée `auditLogs` est écrite.
4. Lecture : URL rendue au chauffeur lui-même et à l'admin (entrée `auditLogs`) ; 403 pour un autre chauffeur ; URL expirant au plus tard 5 minutes après.
5. Détection du type (fonction pure) : un cas accepté et un cas refusé pour chacun des 4 formats.

**Tests `tests/rules/` (émulateur, D-006)**
6. `isolation.test.ts:469-496` réécrit : écriture client de `availability` et de `documents` refusée pour le chauffeur ; création de fiche avec `documents` non vide refusée ; profil (nom, moto, banque) toujours modifiable ; admin inchangé.
7. `storage.test.ts:53-117` : dépôt et suppression par le chauffeur refusés ; lecture par le chauffeur et l'admin conservée ; `driverUploads/` refusé à tous les clients.

**Prévisualisation Vercel (Fayssal)**
8. Web chauffeur : en service / hors service, dépôt d'une photo de 8 Mo et d'un PDF, refus « Contactez Izymoto… » pour un actif, ouverture d'un document par l'admin.

**Ensemble**
9. `npx tsc --noEmit`, `npm test` et la CI sont verts. `tests/api/rides.test.ts`, `push*.test.ts` et `account-delete.test.ts` restent verts.

---

## Hors périmètre

- Écrans de l'appli (M3).
- Limitation de débit et App Check (réserve 2.1).
- Revalidation par l'admin d'un document remplacé.
- Conversion HEIC pour l'affichage.
- Passage par le serveur des actions admin (valider, suspendre), qui restent des écritures client admin.
- Nettoyage des anciens fichiers orphelins.

---

## Actions hors code de Fayssal

1. **À vérifier** : le bucket existe en production et `storage.rules` y est déployé (`storage.rules:3-7`). Sinon M3a ne fonctionne qu'en staging.
2. Ajouter une règle de cycle de vie sur le bucket : suppression de `driverUploads/` après 1 jour.
3. Configurer le CORS du bucket pour le `PUT` depuis `https://izymoto.com` et les prévisualisations Vercel. **À vérifier** : le CORS Storage accepte-t-il un joker `*.vercel.app` ?
4. Lancer le script ponctuel de révocation des jetons existants, si la décision 6 est retenue.
5. Accorder explicitement la modification des règles (décision 3), puis la valider en porte 2.

---

## Décisions à prendre (porte 1 M3a)

1. **Transport des fichiers** (limite de 4,5 Mo) :
   - (b) URL de dépôt signée par le serveur, puis finalisation serveur (**recommandé**) : garde 10 Mo pour le web et l'appli, et toutes les vérifications restent côté serveur. Nuance avec D-020 : l'appli envoie les octets elle-même, mais seulement vers l'adresse, le type et la taille fixés par le serveur. **À vérifier** en début de lot : l'émulateur Storage accepte-t-il un `PUT` signé ? Sinon, les tests déposent le fichier temporaire par l'Admin SDK, et la signature est vérifiée sur staging.
   - (a) Envoi multipart direct à la route : plus simple, mais limite réelle d'environ 4 Mo. Les photos compressées de l'appli passent ; les PDF scannés et les HEIC/PNG du web au-delà de 4 Mo sont refusés.
   - (c) Dépôt client dans un dossier temporaire protégé par les règles, ou envoi en morceaux : contraire à D-020, ou trop complexe.
2. **Lecture par URL signée courte** : dans M3a (**recommandé** : imposée par l'écriture côté serveur, et elle apporte le journal admin) — ou lot à part (le serveur devrait alors créer des jetons de téléchargement en attendant).
3. **Règles** :
   - retirer `availability` et `documents` des écritures client et passer tout le web sur les routes (**recommandé** : un seul chemin, et le verrou de D-020 devient réel) ;
   - ou garder le dépôt direct pour les fiches `pending` seulement (l'inscription web reste inchangée, mais deux chemins coexistent) ;
   - ou ne rien changer (le verrou reste contournable).
4. **Hors service pendant une course** : autorisé (**recommandé** : la fin de course reste possible) — ou refusé (409).
5. **`offline` pour une fiche non `active`** : accepté (**recommandé** : sans risque, permet de corriger un état incohérent) — ou `active` seulement, au sens strict de D-020.
6. **Jetons des documents déjà déposés** : les révoquer par un script ponctuel de l'Admin SDK (**recommandé** : sinon les anciennes URL restent ouvertes) — ou les laisser.
7. **Remplacement par un chauffeur `pending`** : l'ancien fichier est supprimé (**recommandé**) — ou il est conservé.
