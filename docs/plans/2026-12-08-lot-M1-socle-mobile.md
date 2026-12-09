# Cadrage — lot M1 « socle mobile Expo »

Date : 2026-12-08 · Statut : **validé par Fayssal (porte 1, 2026-12-08, options recommandées retenues — D-018)** · Classement : **SENSIBLE** (authentification) · Branche : `lot/M1-socle-mobile` · Plan parent : `docs/plans/2026-10-13-applis-mobiles.md` (D-015) · Priorité de test : **iPhone (TestFlight)**.

État des comptes au 2026-12-08 : Apple Developer de la société **confirmé** (accord signé, D-U-N-S validé) ; organisation Expo **IZYMOTO** créée ; Google Play Console **en attente** (non bloquant : seule la distribution Android de test attend, pas la compilation).

Découpage proposé en deux sous-lots, chacun sur sa branche, relu par `securite-reviewer` et `qa-tests` (décision 10) :
- **M1a — « Se connecter avec Apple » côté web et serveur** (`lot/M1a-connexion-apple`) : testable sur la prévisualisation Vercel, indépendant de l'appli.
- **M1b — socle `mobile/` et appli Chauffeur minimale** (`lot/M1b-socle-expo`) : connexion e-mail / Google / Apple, liens profonds, EAS, TestFlight.

---

## Constat

**Dépôt et outillage**
- Pas de dossier `mobile/`. Le `tsconfig.json` racine inclut `**/*.ts` et `**/*.tsx` : sans exclusion, le code de l'appli serait vérifié (et ferait échouer) `next build` et la CI du site.
- La CI (`.github/workflows/ci.yml`) ne vérifie que le site (types + `npm test` sur l'émulateur).
- Les routes API acceptent déjà un jeton Firebase en `Authorization: Bearer` (`requireAuth`, `requireRecentAuth` dans `lib/firebase/admin-server.ts`) : l'appli peut les appeler sans changement côté serveur. Le CORS ouvert de `vercel.json` ne concerne pas une appli native.
- `/api/push/register` et `/unregister` (lot 2.3) attendent déjà `app: chauffeur | client` et `platform: ios | android`. La recette réelle des notifications est reportée à M1 (points ouverts du plan).

**Connexion actuelle (web)**
- E-mail / mot de passe et Google (`signInWithPopup`) dans `contexts/AuthContext.tsx`, utilisés par `app/connexion/page.tsx` et `app/inscription/page.tsx`. Le profil `users/{uid}` est créé côté navigateur (règles : rôle `client` ou `driver` seulement, champs `displayName`, `photoURL` autorisés).
- **Aucune connexion Apple.** Seule la reconnexion Apple avant suppression est codée (`app/profil/page.tsx`, lot 2.2), mais le fournisseur Apple n'est pas activé dans Firebase : elle ne peut pas fonctionner aujourd'hui.
- Apple refuse une appli qui propose Google sans Apple (règle 4.8 de la revue).

**Points propres à Apple, à traiter dans ce lot**
- **Révocation à la suppression du compte** : Apple exige que la suppression d'un compte créé avec Apple révoque les jetons Apple (règle 5.1.1(v)). La suppression du lot 2.2 (`lib/account/deleteAccount.ts`) révoque les sessions Firebase, pas les jetons Apple.
- **Adresse masquée** (« Masquer mon adresse ») : l'e-mail est du type `xxx@privaterelay.appleid.com`, marqué vérifié.
  - Les e-mails Resend partent de `contact@izymoto.com` : Apple ne les relaie que si cette adresse (ou le domaine `izymoto.com`, avec SPF/DKIM valides) est déclarée dans le compte Apple Developer. Sinon, confirmation de réservation, « paiement à confirmer » et avis ne sont jamais reçus.
  - Les invitations entreprise exigent que l'e-mail du compte soit celui de l'invitation (`lib/company/invitations.ts`) : un compte Apple masqué ne pourra pas accepter une invitation. Comportement correct (sécurité), mais le message doit l'expliquer.
- **Nom** : Apple ne transmet le nom qu'à la **première** connexion ; il faut l'enregistrer à ce moment-là, sinon il est perdu.
- **Même e-mail, autre méthode** : un client déjà inscrit par e-mail ou Google qui choisit Apple avec la même adresse reçoit l'erreur Firebase `account-exists-with-different-credential`. Aucun message prévu aujourd'hui.

**Liens universels**
- Pas de `/.well-known/apple-app-site-association` ni de `/.well-known/assetlinks.json` sur izymoto.com. Un fichier sans extension dans `public/` n'est pas servi en `application/json`.
- Espace chauffeur web : `/chauffeur`, `/chauffeur/connexion`, `/courses`, `/mes-courses`, `/profil`, `/inscription`.

---

## Solution

### M1a — « Se connecter avec Apple » (web + serveur)

1. **Configuration Apple / Firebase** (actions de Fayssal, voir « Actions hors code ») : fournisseur Apple activé dans Firebase Auth avec l'identifiant de service web, l'équipe, la clé et le domaine de retour `https://<authDomain>/__/auth/handler`.
2. **`AuthContext`** : `signInWithApple()` sur le modèle de `signInWithGoogle()` (`OAuthProvider("apple.com")`, portées `email` et `name`), même création ou mise à jour de `users/{uid}` (rôle `client`, aucun nouveau champ, donc **aucune modification des règles Firestore**). Nom transmis à la première connexion enregistré dans `displayName` s'il est présent ; sinon il sera demandé à la réservation, comme aujourd'hui pour une information manquante.
3. **Boutons « Continuer avec Apple »** sur `/connexion` et `/inscription`, au format exigé par Apple (logo, libellé, noir ou blanc), à côté de Google.
4. **Messages d'erreur en français** : fenêtre fermée, `account-exists-with-different-credential` (« Un compte existe déjà avec cette adresse : connectez-vous avec votre méthode habituelle »), pas de liaison automatique de comptes.
5. **Invitation entreprise** : si l'e-mail du compte est une adresse masquée Apple, message explicite (« acceptez l'invitation avec l'adresse à laquelle elle a été envoyée »). La vérification serveur ne change pas.
6. **Révocation Apple à la suppression** (décision 5) : avant l'appel à `/api/account/delete`, la reconnexion Apple déjà prévue fournit un code d'autorisation frais, utilisé pour révoquer le jeton Apple. Échec de révocation → la suppression continue et l'échec est journalisé (`auditLogs`), pour ne jamais bloquer un utilisateur qui veut partir.
7. **Fichiers d'association** pour les liens universels (servis par une route Next en `application/json`, sans toucher au middleware) : `/.well-known/apple-app-site-association` et `/.well-known/assetlinks.json`, voir M1b §4.

### M1b — Socle `mobile/` et appli Chauffeur minimale

**1. Organisation du code** (décision 1)
- `mobile/` autonome dans le dépôt, avec son propre `package.json` et son verrou : espaces de travail npm `mobile/apps/chauffeur` (créée dans ce lot) et `mobile/packages/shared` (code commun aux deux applis). `mobile/apps/client` sera créée en M4 sur le même socle.
- **Un seul code pour iPhone et Android** dans chaque appli : Expo (dernière version stable du SDK au moment de l'implémentation, figée dans le lot), TypeScript strict, Expo Router (navigation et liens profonds).
- Racine du site : `mobile` exclu du `tsconfig.json` et du lint ; `.vercelignore` contient `mobile/`. Aucun impact sur `next build`.
- `packages/shared` contient : initialisation Firebase, connexion, client des routes API (jeton en `Bearer`, URL du serveur par profil), enregistrement des notifications, lecture des liens profonds. Aucune logique de prix ni de paiement (le serveur reste la source de vérité).

**2. Firebase dans l'appli** (décision 2)
- SDK JavaScript `firebase` (même version majeure que le site), session conservée avec `getReactNativePersistence(AsyncStorage)`.
- Configuration publique en `EXPO_PUBLIC_FIREBASE_*` (équivalent des `NEXT_PUBLIC_*`). **Aucun secret dans l'appli** (clés Stripe secrètes, compte de service, jeton Expo restent côté serveur).
- Projet Firebase par profil de compilation (décision 7).

**3. Connexion dans l'appli Chauffeur**
- **E-mail / mot de passe** : `signInWithEmailAndPassword`, « mot de passe oublié » (`sendPasswordResetEmail`).
- **Google** (décision 3) : `@react-native-google-signin/google-signin` → jeton d'identité → `GoogleAuthProvider.credential` → `signInWithCredential`.
- **Apple** (iPhone) : `expo-apple-authentication` (bouton officiel Apple) avec **nonce** (aléatoire via `expo-crypto`, empreinte SHA-256 envoyée à Apple, valeur brute à Firebase) → `OAuthProvider("apple.com").credential` → `signInWithCredential`. Nom de la première connexion enregistré (`updateProfile` + `displayName`). Pas de bouton Apple sur Android (décision 4).
- **Compte sans profil chauffeur** (décision 6) : après connexion, l'appli lit `users/{uid}` et `drivers/{uid}`. Pas de rôle `driver` → écran « Ce compte n'est pas un compte chauffeur » avec lien vers `izymoto.com/chauffeur/inscription`, déconnexion et suppression du compte. **L'appli ne crée aucun profil.** Chauffeur en attente de validation → écran d'attente.
- **Déconnexion** : `/api/push/unregister` puis `signOut`.
- **Supprimer mon compte** (exigence Apple pour toute appli où un compte peut être créé, ce qui est le cas avec Apple et Google) : reconnexion selon la méthode (mot de passe, Google, Apple), révocation Apple (comme M1a §6), puis `POST /api/account/delete` existant ; refus du serveur affichés tels quels.

**4. Liens profonds**
- Schéma de l'appli Chauffeur : `izymoto-chauffeur://`. Le schéma `izymoto://` est réservé à l'appli Client (M4) : deux applis ne doivent pas se disputer le même schéma.
- Liens universels `https://izymoto.com/chauffeur/…` (sauf `/chauffeur/inscription`, qui reste web) vers l'appli Chauffeur si elle est installée, le site sinon. Les chemins client (`/paiement/confirmer/*`, `/entreprise/invitation/*`) seront ajoutés au même fichier en M4.
- Android : `assetlinks.json` avec l'empreinte du certificat de signature EAS ; l'empreinte de « signature par Google Play » sera ajoutée quand la Play Console sera active.
- Ouverture depuis une notification : données `type` + `bookingId` (lot 2.3) → écran de la course.
- **Règles de sécurité** : un lien n'accorde aucun droit (l'écran relit la donnée avec le jeton de l'utilisateur, les règles et le serveur décident) ; aucun jeton ni secret dans un lien ; ouvrir un lien ne déclenche jamais d'action (accepter, payer, supprimer) sans confirmation ; paramètres validés (format de `bookingId`), chemin inconnu → accueil.

**5. Contenu de l'appli Chauffeur en M1** (le reste en M3)
- Écrans : connexion, compte non chauffeur, attente de validation, accueil « vos courses arrivent bientôt dans l'appli », profil (e-mail, déconnexion, suppression).
- Notifications : permission demandée **après** la connexion avec un écran d'explication, jeton Expo enregistré via `/api/push/register` (`app: chauffeur`). Sert à la recette notifications reportée du lot 2.3.

**6. Compilation et distribution (EAS)**
- Projet EAS dans l'**organisation Expo IZYMOTO** (pas un compte personnel), identifiant `com.izymoto.chauffeur` sur iOS et Android.
- Profils `eas.json` : `development` (client de développement, installation interne), `preview` (installation interne : iPhone enregistrés, APK Android), `production` (TestFlight / fichier AAB pour Google Play).
- iOS : certificats, profils et clé de notifications APNs gérés par EAS via une clé d'API App Store Connect ; envoi vers TestFlight par `eas submit`. Testeurs **internes** TestFlight d'abord (pas de revue Apple) ; testeurs externes ensuite (revue bêta allégée).
- Android : compilation EAS dès M1 (clé de signature gérée par EAS) ; APK `preview` installable directement sur les téléphones de test ; test interne Google Play quand la Play Console sera confirmée.
- Numéros de version gérés par EAS (`appVersionSource: remote`, incrément automatique).
- Déclarations iOS : `ITSAppUsesNonExemptEncryption: false` (chiffrement standard uniquement), manifeste de confidentialité (`PrivacyInfo.xcprivacy`) avec les API « à justification » utilisées (stockage local).
- Mises à jour JavaScript sans nouvelle revue (`expo-updates`) : décision 8.
- Les compilations EAS sont lancées **à la main** (quota de l'offre Expo), pas par la CI.

**7. CI**
- Nouveau job `mobile` dans `ci.yml` : `npm ci` dans `mobile/`, types TypeScript, `npx expo-doctor`, tests Vitest des fonctions pures de `packages/shared` (lecture des liens profonds, nonce, client API). Pas de nouveau framework de tests (D-009).
- Le job `verify` du site reste inchangé et vert.

---

## Critères d'acceptation

**M1a (web, prévisualisation Vercel)**
- Sur `/connexion` et `/inscription`, « Continuer avec Apple » crée un compte (profil `users/{uid}` rôle `client`) ou connecte un compte existant, avec adresse réelle **et** avec adresse masquée.
- Une adresse e-mail déjà utilisée par un compte e-mail ou Google → message clair, aucun compte en double, aucune liaison automatique.
- Un e-mail transactionnel (confirmation de réservation) envoyé à une adresse masquée Apple arrive dans la boîte réelle.
- Une invitation entreprise ouverte avec un compte Apple masqué → refus avec le message prévu ; avec un compte à la bonne adresse → acceptée (non-régression).
- Un compte Apple peut se supprimer depuis `/profil` (reconnexion Apple), et le jeton Apple est révoqué (l'appli n'apparaît plus dans « Identifiant Apple → Se connecter avec Apple » du testeur) ; un échec de révocation n'empêche pas la suppression et est journalisé.
- `/.well-known/apple-app-site-association` et `/.well-known/assetlinks.json` répondent en 200, `application/json`, sans redirection.
- Aucune modification de `firestore.rules`, du middleware ni du tunnel de paiement. `npx tsc --noEmit` et `npm test` verts ; non-régression connexion e-mail et Google.

**M1b (appli)**
- L'appli Chauffeur compile pour iOS et Android depuis le **même code**, avec EAS, dans l'organisation Expo IZYMOTO.
- Une compilation `production` iOS est disponible dans **TestFlight** et s'installe sur un iPhone réel de testeur interne.
- Une compilation Android (APK `preview`) s'installe sur un téléphone réel.
- Sur iPhone : connexion par e-mail, Google et Apple d'un chauffeur validé → accueil ; la session survit à la fermeture de l'appli. Sur Android : e-mail et Google.
- Un compte sans rôle `driver` voit l'écran « compte non chauffeur » et n'accède à aucun écran chauffeur ; aucun document `users` ou `drivers` n'est créé par l'appli.
- Recette notifications (plan, points ouverts) : un iPhone enregistré reçoit une notification envoyée depuis la production, avec « Enhanced Security » activé ; toucher la notification ouvre l'écran prévu.
- `https://izymoto.com/chauffeur/mes-courses` ouvre l'appli si elle est installée ; `izymoto-chauffeur://` aussi ; un lien avec un `bookingId` invalide ou un chemin inconnu mène à l'accueil sans erreur ; aucun lien ne déclenche d'action.
- Déconnexion → le jeton d'appareil n'est plus enregistré pour ce compte (`/api/push/unregister`). Suppression du compte depuis l'appli pour chacune des trois méthodes.
- Aucun secret dans le code ou la configuration de l'appli (vérifié par `securite-reviewer` sur le paquet compilé et `app.config`).
- `next build`, `npx tsc --noEmit` racine et le nouveau job CI `mobile` verts.

---

## Hors périmètre

Fonctionnalités chauffeur (pool, accepter, mes courses, documents : M3), position en arrière-plan (M3b), appli Client (M4), paiement dans l'appli, fiches stores et revue App Store publique (M5), test interne Google Play (attend la Play Console), bouton Apple sur Android.

---

## Actions hors code de Fayssal (complément M0, avant l'implémentation)

Dans le compte Apple Developer de la société :
1. Identifiant d'appli `com.izymoto.chauffeur` avec les capacités « Sign In with Apple », « Push Notifications » et « Associated Domains » (`com.izymoto.client` peut être réservé dès maintenant).
2. Identifiant de service web pour Apple (ex. `com.izymoto.web`) : domaine `izymoto.com` et adresse de retour Firebase `https://<authDomain>/__/auth/handler`.
3. Clé « Sign In with Apple » (`.p8`) : identifiant de clé + identifiant d'équipe, à saisir dans Firebase (jamais dans le dépôt).
4. « Sign in with Apple for Email Communication » : déclarer `contact@izymoto.com` (et le domaine `izymoto.com`, SPF/DKIM de Resend valides).
5. App Store Connect : créer la fiche de l'appli Chauffeur, une clé d'API pour EAS, inviter les testeurs internes.

Dans Firebase / Google Cloud : activer le fournisseur Apple ; déclarer les applis iOS et Android `com.izymoto.chauffeur` ; créer les identifiants OAuth Google iOS et Android (empreinte SHA-1 fournie par EAS).

Dans Expo : vérifier les droits de compilation de l'organisation IZYMOTO (offre gratuite suffisante pour démarrer).

---

## Décisions à prendre (porte 1 M1)

1. **Organisation du code** : `mobile/` avec espaces de travail `apps/chauffeur` (M1), `apps/client` (M4) et `packages/shared` (recommandé, deux applis distinctes conformément à D-005) — ou un seul projet Expo produisant deux applis par variantes de configuration (moins de fichiers, mais code et dépendances des deux applis mélangés).
2. **Firebase dans l'appli** : SDK JavaScript, le même que le site (recommandé : code partagé, pas de module natif Firebase) — ou `@react-native-firebase` (natif, plus lourd à configurer).
3. **Google dans l'appli** : `@react-native-google-signin/google-signin`, version gratuite (recommandé).
4. **Apple sur Android** : non (recommandé ; Apple ne l'exige que sur iPhone, et ça demande un aller-retour web) — ou oui, par le navigateur.
5. **Révocation des jetons Apple à la suppression** : côté appareil avec la fonction Firebase `revokeAccessToken` et le code d'autorisation de la reconnexion (recommandé : aucun nouveau secret serveur ; à vérifier en début d'implémentation sur le web) — ou route serveur qui appelle Apple avec la clé `.p8` (nouvelle variable secrète Vercel). Dans les deux cas, un échec ne bloque pas la suppression.
6. **Compte sans profil chauffeur dans l'appli Chauffeur** : écran d'information + lien vers l'inscription web + suppression possible, aucune création de profil dans l'appli (recommandé).
7. **Projet Firebase des compilations** : `production` / TestFlight sur la **production** (nécessaire pour la recette notifications, avec un compte chauffeur de test) et `development` / `preview` sur le projet de **staging** (recommandé) — ou tout sur staging jusqu'à M3.
8. **Mises à jour JavaScript sans revue (`expo-updates`)** : activées dès M1 avec un canal par profil (recommandé : les ajouter plus tard imposerait une nouvelle compilation native) — ou plus tard.
9. **Agent d'implémentation** : créer dès maintenant l'agent `mobile-expo` prévu en phase 4 par D-007 (recommandé : on entre dans la phase mobile ; demande une mise à jour de D-007 par Fayssal) — ou confier M1 à `dev-fullstack`.
10. **Découpage** : M1a (Apple web + serveur) puis M1b (appli), sur deux branches (recommandé : M1a est testable seul sur Vercel et débloque la configuration Apple) — ou un seul lot.
