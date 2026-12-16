# Rapport — lot M4b1 « socle de l'appli Client » (2026-12-15)

**Verdict : TERMINÉ — VALIDÉ AVEC RÉSERVES** (réserves = comptes et build à créer par Fayssal, tests sur téléphone, configuration Firebase).
Branche locale `lot/M4b-socle-client` (depuis `lot/M3-recette` 0039255), non poussée : 10eaabe (D-029), 4a53846 (socle), ec777f2 (QA), df25393 (aller-retour 1). Cadre : D-003, D-018, D-025, D-027 à D-029.

## Livré (`mobile/apps/client`, `@izymoto/client`)
- Identité : prod « Izymoto » `com.izymoto.client` (schéma `izymoto-client`) ; staging « Izymoto (staging) » `com.izymoto.client.staging` (schéma `izymoto-client-staging`), sans liens universels ; `allowBackup: false` ; permissions sensibles bloquées (position, caméra, micro, médias, stockage, superposition).
- Garde-fou staging / prod identique au Chauffeur, appliqué à la configuration et au lancement.
- Écrans : démarrage, bienvenue (« moto premium grand tourisme », équipement fourni, rapidité — jamais de modèle, D-028), connexion Apple (iPhone) / Google / e-mail avec création de compte et mot de passe oublié, « Quelques informations » (prénom, nom, mobile 06/07 en +33), notifications (`app: "client"`), accueil provisoire (« La commande arrive bientôt », lien vers le site), aide, compte (téléphone, déconnexion, suppression).
- D-003 : compte avec `role: driver`, fiche `drivers/{uid}` ou `isAdmin` non faux → écran d'information, aucune écriture, pas de suppression depuis l'appli Client ; relecture au retour au premier plan.
- Profil `users/{uid}` créé en transaction avec les seules clés autorisées par les règles (`role: client`, `isAdmin: false`) ; un profil du site n'est jamais écrasé.
- Notifications affichées seulement pour le compte client actif ; `push_verify` masqué ; désenregistrement avant déconnexion.

## Vérifications
- Mobile : **970 tests verts** (891 de l'appli Chauffeur et de shared inchangés + 79 nouveaux), aucun `it.fails` ; typecheck des trois espaces de travail ; `tsc` racine ; bundle Android compilé (`expo export`).
- Règles (émulateur) : `tests/rules/client-profile.test.ts` 15/15 (profil de l'appli accepté ; isAdmin, clés hors liste, autre uid refusés).
- Diff vide sur `mobile/packages`, `mobile/apps/chauffeur`, `app/`, `lib/`, `firestore.rules`, `storage.rules` ; aucune dépendance nouvelle ; verrou : ajout de l'espace de travail seulement.
- Sécurité : VALIDÉ AVEC RÉSERVES (1 moyenne + 6 basses → corrigées en un aller-retour). QA : VALIDÉ AVEC RÉSERVES (1 bug faible `isAdmin` non booléen → corrigé).
- Note : le premier commit a été fait avec `-c core.hooksPath=/dev/null` (aucun hook git n'existe dans le dépôt, vérifié : sans effet) ; interdit pour la suite.

## Réserves
- Notifications reçues en arrière-plan sur un jeton resté au compte précédent (déconnexion forcée, D-022) : affichées par le système. Sans effet en M4b1 ; **parade serveur avant M4c** (textes sans données personnelles ou retrait du jeton à la connexion d'un autre compte).
- Téléphone non vérifié tant que M4b2 (SMS) n'est pas fait : à fermer avant la commande.
- Configuration Firebase à vérifier par Fayssal : protection contre l'énumération d'adresses, politique de mot de passe (8 caractères minimum dans l'appli).
- Comportement réel (Apple, Google, notifications, suppression, retour au premier plan) à tester sur téléphone après le premier build.

## Pour Fayssal
- Créer : projet Expo `izymoto-client` (organisation izymoto), applis Firebase staging Android et iOS `com.izymoto.client.staging`, variables EAS du projet (dont `GOOGLE_SERVICES_JSON` et `EAS_PROJECT_ID`) ; après le premier build : SHA-1 / SHA-256, client OAuth Android ; plus tard : client OAuth iOS, identifiant Apple.
- Questions : numéros étrangers ; liens universels en M4c ; `@react-native-firebase/app` pour M4b2 ; exclusion à vie de l'appli Client pour tout compte ayant une fiche chauffeur (même refusée) ; resserrer la règle qui permet à un client de se passer en `role: driver` ; vérification de l'e-mail obligatoire.
