# Lot « IBAN journalisé » — plan technique

Date : 2026-12-13 · Porte 1 : accord de Fayssal du 2026-12-13 (« règles + route serveur + journal d'audit, relecture sécurité, tests émulateur ; AUCUN déploiement de règles ») · **SENSIBLE**
Base : `lot/M3e-gains` (3ad2828) · Branche : `lot/IBAN-journalise` · `dev-fullstack`, puis `securite-reviewer` + `qa-tests`.
Références : D-016 (journal conservé, pseudonymisé à la suppression), D-020/D-021 (écritures sensibles par route), D-022, D-023, « Qui voit quoi » (IBAN : chauffeur = les siens ; admin = « Oui, journalisé »).
**Interdits** : Stripe, paiement, webhook, `middleware.js`, **structure d'auth (`lib/firebase/admin-server.ts` non modifié)**, `mobile/`, dépendances, `firestore.indexes.json`, `storage.rules`, toute règle hors `match /drivers/{uid}`, tout déploiement. Commits **sans** trailer Co-Authored-By.

## Décisions du chef (défauts protecteurs, à valider par Fayssal)
- Q1 : l'admin ne peut plus écrire `bank` depuis le navigateur (route journalisée). Q1 bis : la lecture brute admin de `drivers/{uid}` (console) reste possible — limite connue, lot ultérieur (collection serveur seule).
- Q2 : **pas de modification de `admin-server.ts`** (interdit de toucher l'auth) → variante double appel : `requireRecentAuth`, et si « reconnexion requise », repli `requireAuth` pour la première saisie seulement.
- Q3 : chauffeur `suspended` → modification refusée (admin seulement).
- Q4 : pays de la zone SEPA.
- Q5 : ni IP ni navigateur ; pas d'empreinte en v1 ; pas de purge dans ce lot (durée à fixer).
- Q6 : IBAN déjà présent chez un autre chauffeur → signalé dans le journal et la fiche admin, sans refus.
- Q7 : politique de confidentialité **non modifiée** (texte à corriger après avis juridique).
- Q9 : pas d'alerte e-mail admin en v1.
- Q8 (versements manuels ou Stripe Connect) : non tranché ; ce lot garde l'IBAN dans `drivers/{uid}.bank.iban`.

## 0. Constats
- `firestore.rules` l.135-143 : `'bank'` modifiable par le chauffeur ; l.112-130 : `'bank'` accepté au create.
- `createDriverProfile` écrit toujours `bank: { iban: "", bic: "", accountHolder: "" }`.
- Inscription `app/chauffeur/inscription/page.tsx:230-240, 271-276, 614-645` (et l.124 recharge l'IBAN complet) ; profil `app/chauffeur/profil/page.tsx:52-53, 71, 245-270` ; admin `app/admin/chauffeurs/[uid]/page.tsx:331-342` (en clair, sans journal).
- `auditLogs` existe (Admin SDK, règles `read, write: if false` l.311-313), schéma `{ actorUid, actorRole, action, targetUid?, details, at }`, pseudonymisé par `deleteAccount.ts:254-258`.
- `requireRecentAuth` (`admin-server.ts:128-151`, 5 min) ; UI de reconnexion `app/profil/page.tsx:190-230` ; jetons forgés `tests/api/account-delete.test.ts:44-66`.
- Quota modèle `lib/drivers/documentsServer.ts:72-83` ; e-mail modèle `lib/emails/holdActionRequiredEmail.ts`.
- Mobile lit `drivers/{uid}.bank.iban` (`earnings.ts`) → **forme conservée**.

## 1. Règles (`match /drivers/{uid}` seulement)
1. create chauffeur : `bank` absent ou exactement `{'iban': '', 'bic': '', 'accountHolder': ''}`.
2. update chauffeur : `'bank'` retiré de `affectedKeys().hasOnly([...])`.
3. update admin : `isAdmin() && !diff.affectedKeys().hasAny(['bank'])`.
4. Commentaire d'en-tête mis à jour. `auditLogs` inchangé.
Tests `tests/rules/driver-bank.test.ts` : chauffeur pending/active : `update({bank})`, `update({"bank.iban"})`, `set merge`, `update({firstName, bank})`, `bank: {}` / `null` refusés ; témoins profil / moto / bank identique acceptés ; create absent/vide OK, rempli / clé en plus / `{}` / `null` refusés ; admin `update({bank})` refusé, témoins statut et `documents.rib` OK ; `auditLogs` fermé pour tous ; fiche d'autrui refusée. Adapter `tests/rules/isolation.test.ts:521-527` (seul test existant modifiable, car il encode l'ancien comportement).

## 2. Route `POST /api/driver/bank`
- Corps `{ iban, bic?, accountHolder }` ; uid du jeton seulement. 200 `{ changed, notified?, bank: { ibanMasked, bic, accountHolder, updatedAt } }`, `Cache-Control: no-store`, **jamais l'IBAN complet**.
- Erreurs : 401, 401 `RECENT_LOGIN_REQUIRED`, 404 `NO_DRIVER`, 403 `BANK_LOCKED` (`rejected`, `deleted`, `suspended`), 400 `INVALID_IBAN` / `IBAN_COUNTRY_NOT_ALLOWED` / `INVALID_BIC` / `INVALID_HOLDER`, 429 `RATE_LIMITED`, 503.
- Connexion récente (≤ 5 min) exigée si un IBAN est déjà enregistré (contrôle dans la transaction) ; première saisie sans. Valeur identique → `changed: false`, rien d'écrit.
- Statuts autorisés : `pending`, `active`.
- Validation `lib/drivers/iban.ts` (pure) : ≤ 200 caractères, espaces retirés, majuscules, ASCII `[A-Z0-9]` seulement ; `^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$` ; longueur par pays SEPA (UE 27 + IS, LI, NO, CH, GB, MC, SM, VA, AD) ; mod 97 == 1 ; clés 00, 01, 99 refusées. BIC facultatif `^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$`. Titulaire 2-70 caractères `^[\p{L}\p{M}0-9 .,'’&()/-]+$`u, sans contrôle ni `<>`. `maskIban` copié à l'identique de `mobile/packages/shared/src/earnings.ts` (commentaire de renvoi, pas d'import croisé).
- Quota `bankChangeQuota: { windowStart, count }` : 3 changements réussis / 24 h ; échecs de validation non comptés.
- `lib/drivers/bankServer.ts` `setDriverBank(actor, targetUid, input, { recent, reason? })`, une transaction : lire fiche → statut → identique ? → connexion récente si IBAN existant → quota → `update bank { iban, bic, accountHolder, updatedAt, updatedBy }` + `bankChangeQuota` + `updatedAt` → `auditLogs` (§ 3). Avant la transaction : `drivers where bank.iban == nouvel` → `details.ibanSharedWithOtherDriver: true` le cas échéant.
- E-mail `lib/emails/bankChangedEmail.ts` (Resend, modèle existant) au chauffeur après validation : date/heure Paris, « par vous » / « par l'équipe Izymoto », **« •••• 0189 » (4 derniers seulement)** + pays, lien contact. Échec → 200 `notified: false` + `auditLogs` `driver.bank.notify_failed`, sans données dans les journaux.

## 3. Journal `auditLogs`
Actions `driver.bank.update`, `admin.bank.read`, `driver.bank.notify_failed`. `driver.bank.update` : `{ action, actorUid, actorRole, targetUid (toujours), details: { from: { ibanMasked|null, country|null }, to: { ibanMasked, country }, bicChanged, holderChanged, firstEntry, reason?, ibanSharedWithOtherDriver? }, at }`. **Jamais** IBAN complet, titulaire, BIC en clair, IP, navigateur.

## 4. Routes admin
- `GET /api/admin/drivers/[uid]/bank` (`requireAdmin`, uid validé) → IBAN clair, `no-store`, entrée `admin.bank.read`.
- `POST /api/admin/drivers/[uid]/bank` `{ iban, bic?, accountHolder, reason }` : connexion récente + admin (modèle `app/api/admin/user/delete/route.ts`), motif obligatoire ≤ 500, même `setDriverBank` (`actorRole: "admin"`, sans quota, journal + e-mail), tout statut sauf `deleted`.
- `GET /api/admin/drivers/[uid]/bank/history` : `auditLogs where targetUid == uid` (égalité seule, pas d'index composite), filtre mémoire `driver.bank.*` / `admin.bank.read`, tri `at` décroissant, ≤ 100, valeurs masquées seulement.

## 5. Site
- `lib/firebase/drivers.ts` : `updateDriverProfile` sans `bank` dans son type ; `driverApi` : `setDriverBank`, `getDriverBankAsAdmin`, `setDriverBankAsAdmin`, `getDriverBankHistory` ; l'erreur porte `code`.
- `lib/auth/reauthenticate.ts` (reprend la logique de `app/profil/page.tsx:200-225`, sans remanier cette page).
- Profil chauffeur : section bancaire en lecture (IBAN masqué), bouton « Modifier », formulaire jamais prérempli, validation client avec `lib/drivers/iban.ts`, invite de reconnexion sur `RECENT_LOGIN_REQUIRED` puis un seul nouvel essai.
- Inscription : étape RIB → `setDriverBank` ; fiche reprise : IBAN masqué affiché, champ vide « laisser vide pour conserver » ; l.124 ne recharge plus l'IBAN complet.
- Admin : masqué par défaut, bouton « Afficher l'IBAN complet (consultation journalisée) », « Modifier » avec motif, bloc « Historique bancaire » (+ avertissement IBAN partagé).
- Mobile : rien.

## 6. Commits (règles en dernier)
1. validation/masquage + tests ; 2. route chauffeur + transaction + journal + e-mail + tests ; 3. routes admin + tests ; 4. site ; 5. règles + tests de règles ; (le rapport est écrit par le chef).

## 7. Tests
- `tests/api/iban.test.ts` : IBAN FR, DE, MC, GB, CH (espaces, minuscules) ; clé fausse ; longueur pays ; hors SEPA (BR) ; Unicode / pleine chasse ; > 34 ; > 200 ; non-chaîne ; BIC 8/11 et invalide ; titulaire vide / 71 / contrôle / `<script>` ; `maskIban` = version mobile.
- `tests/api/driver-bank.test.ts` (émulateur, jetons forgés) : 401 ; 404 ; 403 rejected/deleted/suspended ; uid du corps ignoré ; première saisie pending avec connexion ancienne → 200, bank écrit, journal `firstEntry`, **aucune chaîne du journal ne contient l'IBAN complet ni la partie compte**, e-mail simulé avec « •••• 0189 » seulement, réponse sans IBAN complet ; changement avec `auth_time` 6 min → 401, rien écrit ; 4 min → 200 ; identique → `changed: false` ; 4e en 24 h → 429 ; après 24 h → OK ; Resend en échec → `notified: false` + `notify_failed` ; IBAN partagé signalé.
- Routes admin : non-admin 403 ×3 ; GET clair + `admin.bank.read` ; POST sans motif 400, connexion ancienne 401, sinon `actorRole: "admin"` + e-mail ; historique masqué et trié.
- Suppression de compte : entrées `driver.bank.*` pseudonymisées.
- Règles : § 1.
- `npm test` complet, `npx tsc --noEmit`, `npm run lint` ; tests `mobile/` relancés en témoin.

## 8. Critères d'acceptation
1. Ni chauffeur ni admin n'écrivent `bank` depuis le client ; create = `bank` vide ou absent.
2. La route refuse clé fausse, hors SEPA, non ASCII, titulaire/BIC invalides.
3. Changer un IBAN existant exige une connexion < 5 min ; première saisie à l'inscription sans reconnexion.
4. Changement effectif = fiche + `auditLogs` (masqué) dans la même transaction ; envoi identique = rien.
5. > 3 changements / 24 h → 429.
6. E-mail sans IBAN complet ; échec d'envoi journalisé sans annuler.
7. Profil : masqué, formulaire, reconnexion (mot de passe, Google) sur staging.
8. Admin : masqué, affichage journalisé, historique, modification avec motif.
9. « Mes gains » (mobile) affiche toujours l'IBAN masqué.
10. Suites vertes ; rien modifié dans `mobile/`, `middleware.js`, Stripe, webhook, `package.json`, `admin-server.ts`.

## 9. Déploiement (Fayssal seul ; **site et routes AVANT les règles**)
1. Staging site (avec `RESEND_API_KEY`) + recette (inscription jusqu'au RIB, changement depuis le profil avec reconnexion, e-mail, `auditLogs`, fiche admin, « Mes gains »).
2. Staging règles : comparer avec les règles en production, `firebase deploy --only firestore:rules --project izymoto-staging-1dec9`, vérifier qu'une écriture directe de `bank` est refusée et que profil et inscription fonctionnent.
3. Production site, recette rapide. 4. Production règles. 5. Retour arrière : règles d'abord, puis site.

## 10. Questions ouvertes pour Fayssal
Q1-Q9 ci-dessus (défauts appliqués) ; **Q8 : versements manuels ou Stripe Connect** (change la cible à terme) ; recommandation pour le lot versements : délai de sécurité 48-72 h après un changement d'IBAN ; Q7 : corriger la politique de confidentialité (« IBAN jamais sur nos serveurs » est faux) ; durée de conservation du journal.
