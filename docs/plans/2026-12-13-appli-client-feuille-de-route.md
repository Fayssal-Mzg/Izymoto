# Appli Client — cadrage et feuille de route (lot M4-0)

Date : 2026-12-13 · Statut : **validé par Fayssal (porte 1, 2026-12-13, voir D-025)** — démarrage après la mise en production de l'appli Chauffeur · Cadre : D-005, D-015, D-017, D-018 ; plan `2026-10-13-applis-mobiles.md` (lot M4).
Rédigé sur `lot/M4-cadrage-client`, reporté sur `lot/M3-recette`. Aucun code, aucune règle, aucun déploiement.

## 1. Fonctions client du site (état au 2026-12-13)

| Fonction | Site web | Accès possible depuis une appli |
| --- | --- | --- |
| Réservation au forfait (ville par zones, aéroports, gares), date, priorité < 1 h | tunnel `app/page.tsx` + `app/reserver/components/*`, Google Places | prix affiché : `lib/pricing` (TypeScript pur) ; prix réel recalculé par le serveur (409 `PRICE_CHANGED`) |
| Mise à disposition | affichée, **pas réservable** (hors tunnel) | — |
| Devis (trajets hors forfait, invités) | `POST /api/send-devis` (Bearer facultatif) ; devis connecté aussi écrit en direct dans Firestore | route OK |
| Paiement carte (empreinte puis encaissement admin) | `create-payment-intent` → `PaymentElement` → `finalize-card-booking` | routes Bearer OK ; à brancher sur **PaymentSheet** |
| Empreinte différée (> 5 j) | SetupIntent, carte détachée après la pose (cron) ; `/paiement/confirmer/[id]` si 3-D Secure | routes OK ; page de confirmation = lien profond à prévoir |
| Portefeuille / forfaits | solde et transactions lus dans Firestore ; débit `wallet/debit-for-booking`, hybride `wallet/finalize-hybrid-booking` ; recharge par **Stripe Checkout** (redirection) | débit OK ; recharge = navigateur intégré + retour par lien |
| Carte enregistrée réutilisable | **absente** | — |
| Mes courses | requête Firestore `bookings where userId == uid` | lecture directe (règles en place) |
| Suivi en direct | `app/profil/courses/[id]` : `bookings/{id}` + `rideLocations/{id}` en temps réel, `POST /api/rides/tracking-route` | lecture directe + route OK |
| Annulation par le client | **absente** | — |
| Factures client | **absentes** (PDF généré côté admin seulement) | — |
| Entreprise (création, invitations, budgets) | `app/entreprise`, `app/profil/entreprise`, routes `company/*` | administration = web (D-005) ; collaborateur : réserver sur le budget = à vérifier |
| Compte : e-mail, Google, Apple ; profil ; téléphone | `AuthContext` ; `users/{uid}` écrit en direct ; « téléphone vérifié » = numéro présent dans le profil (pas de SMS) | socle mobile réutilisable ; création du profil à reproduire |
| Suppression de compte | `POST /api/account/delete` (connexion récente) | route OK |
| Notifications de suivi | **serveur prêt** (`ride_accepted`, `en_route`, `arrived`, `started`, `completed`, `payment_action_required`, `app: "client"`) ; le web n'enregistre aucun appareil | route OK |
| E-mail de confirmation de réservation | **EmailJS depuis le navigateur** (`lib/emails/confirmationEmail.ts`) | **manquant** pour l'appli : à passer côté serveur |

## 2. Périmètre proposé

**Version 1 (M4)** : compte (e-mail, Google, Apple sur iPhone, création de compte et profil avec téléphone), réservation au forfait (adresses Google Places, date, priorité), devis pour le reste, paiement PaymentSheet (carte, Apple Pay, Google Pay ; empreinte immédiate ou différée ; portefeuille et hybride si solde), confirmation 3-D Secure différée par lien profond, mes courses, suivi en direct sur carte, notifications de suivi, aide, suppression de compte.

**Plus tard (v1.1 et suivantes)** : recharge du portefeuille dans l'appli (Checkout dans un navigateur intégré), réservation d'un collaborateur sur le budget de son entreprise, carte enregistrée réutilisable, annulation par le client, factures client, mise à disposition, avis. Ces fonctions manquent aussi sur le web : les faire d'abord côté serveur, pour les deux.

## 3. Réutilisation

- `packages/shared` tel quel : `firebase`, `config`, `auth` (+ erreurs, nonce, révocation Apple), `apiClient`, `account`, `profile` (partie `users`), `push` / `pushVerify` (`app: "client"` déjà accepté).
- À paramétrer : `deepLinks` (schémas et préfixe `/chauffeur` écrits en dur), `reminders`, `liveData`.
- Socle `apps/chauffeur` à recopier dans `apps/client` : `app.config.ts` (variantes staging/prod, `APP_VARIANT`), `config-guard.js`, `eas.json`, `_layout.tsx`, `+native-intent.ts`, `login.tsx`, `notifications.tsx`, `session.tsx`, `AccountActions.tsx`, `ui.tsx`.
- Prix : `lib/pricing` à rendre importable par `mobile/` (déplacement vers `packages/shared` avec test de parité, ou route serveur de devis) — à trancher (Q4).
- Nouveau : tunnel de réservation natif, saisie d'adresses, PaymentSheet, carte de suivi, écrans Mes courses / Portefeuille, création de profil.
- Nouvelles dépendances (accord requis) : `@stripe/stripe-react-native` ; `react-native-maps` (carte de suivi, clé Maps Android/iOS) ; saisie d'adresses via une route serveur Places (sans dépendance) ou un SDK.

## 4. Lots proposés

| Lot | Objectif | Classement | Critères de validation |
| --- | --- | --- | --- |
| **M4-0** | Ce cadrage | — | porte 1 de Fayssal sur le périmètre, les dépendances et les questions |
| **M4a** serveur | E-mail de confirmation envoyé par le serveur (web et appli) ; paramètres PaymentSheet (client + clé éphémère si carte enregistrée, sinon secret seul) ; route Places / devis si retenue ; liens profonds client (`/paiement/confirmer`, invitation) | SENSIBLE (argent) | tests API émulateur verts ; aucun changement de prix ni de flux d'empreinte ; e-mail reçu une fois (web et appli) ; relecture sécurité |
| **M4b** socle Client | `apps/client` : variantes staging/prod, garde-fou, connexion e-mail / Google / Apple, création de compte et profil (téléphone), notifications (`app: "client"`), aide, suppression de compte | SENSIBLE (auth) | build `preview` staging installé ; garde-fou refuse les mélanges ; compte créé lisible sur le web ; suppression complète |
| **M4c** réservation | Adresses, forfaits, date, priorité, prix affiché = prix serveur ; devis | SENSIBLE (argent) | mêmes prix que le web sur une grille de trajets ; 409 géré ; devis reçu |
| **M4d** paiement | PaymentSheet carte, Apple Pay, Google Pay ; différé (SetupIntent) ; portefeuille et hybride ; 3-D Secure | SENSIBLE (argent) | cartes de test Stripe (succès, refus, 3-D Secure) ; réservation identique à celle du web dans l'admin ; capture admin OK ; aucun montant venant de l'appli |
| **M4e** courses et suivi | Mes courses, détail, suivi en direct sur carte, notifications de suivi | SENSIBLE (données perso) | position visible pour sa course seulement ; notifications reçues à chaque étape ; aucune donnée d'un autre client |
| **M4f** portefeuille | Solde, historique, recharge (Checkout navigateur), budget collaborateur si retenu | SENSIBLE (argent) | solde identique au web ; recharge test créditée une fois |
| **M5** publication | Fiches stores, captures, déclarations, revue (les deux applis) | LÉGER | appli acceptée par Apple et Google |

Chaque lot : branche dédiée, `mobile-expo` (appli) ou `dev-fullstack` (serveur), `securite-reviewer` + `qa-tests`, rapport dans `docs/rapports/`.

## 5. Questions pour la porte 1

1. Périmètre v1 ci-dessus validé (recharge du portefeuille et budget entreprise en v1.1) ?
2. Dépendances `@stripe/stripe-react-native` et `react-native-maps` autorisées ?
3. Apple Pay et Google Pay dès la v1 ?
4. Prix : déplacer `lib/pricing` dans un paquet partagé (recommandé, test de parité) ou route serveur de devis ?
5. Création de compte dans l'appli Client (recommandé, contrairement à l'appli Chauffeur) ?
6. E-mail de confirmation : passer d'EmailJS (navigateur) à Resend (serveur) pour le web aussi (recommandé, une seule source) ?
7. Ordre : M4 maintenant, ou après la recette staging et la mise en production de l'appli Chauffeur ?
