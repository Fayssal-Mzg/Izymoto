# Appli Client — cadrage et feuille de route (lot M4-0)

Date : 2026-12-13, révisé le 2026-12-15 (vision ergonomique, D-027) · Statut : **validé par Fayssal (porte 1, 2026-12-13, voir D-025)** — démarrage après la mise en production de l'appli Chauffeur · Cadre : D-005, D-015, D-017, D-018 ; plan `2026-10-13-applis-mobiles.md` (lot M4).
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

## 4. Principes d'ergonomie (vision de Fayssal du 2026-12-15, D-027)

Référence : les applis VTC connues des clients (Uber, Bolt, G7). Un utilisateur d'Uber doit s'en servir sans explication.

| # | Principe | Possible avec le serveur actuel ? | À ajouter côté serveur (ou ailleurs) |
| --- | --- | --- | --- |
| 1 | Accueil = carte plein écran sur la position du client, une barre « Où allez-vous ? » | Oui (côté appli : `react-native-maps` + `expo-location`) | Rien. Permission de position « pendant l'utilisation » seulement ; textes stores |
| 2 | Lieux enregistrés (Domicile, Travail), dernières adresses, raccourcis CDG / Orly / gares | Dernières adresses : oui (lecture de ses `bookings`). Raccourcis : oui (liste fixe dans l'appli, mêmes lieux que `lib/pricing`) | Lieux enregistrés : champ `savedPlaces` dans `users/{uid}` → **modification des règles** (liste blanche de mise à jour) + tests émulateur, ou route serveur |
| 3 | Itinéraire, **prix ferme** et durée tout de suite, un bouton « Commander », « maintenant / plus tard » sur le même écran | Prix : oui pour les **trajets au forfait** (`lib/pricing` partagé, recalcul serveur). Hors forfait : seulement un devis | Route de **devis instantané** (prix serveur + itinéraire et durée Google Routes, clé côté serveur) avant réservation ; règle produit pour les trajets hors forfait ; « maintenant » = départ immédiat → **supplément priorité de 20 €** appliqué aujourd'hui sous 1 h (à trancher) |
| 4 | Paiement en un geste : Apple Pay, Google Pay ou carte enregistrée par défaut | Apple Pay / Google Pay : oui via PaymentSheet sur les routes actuelles. **Carte enregistrée : non** (carte détachée après usage) | Client Stripe + clé éphémère + carte par défaut (SetupIntent, `paymentMethods`) ; ne plus détacher la carte quand le client a choisi de l'enregistrer → **tunnel de paiement** (après la mise en production Chauffeur, D-025) |
| 5 | Attente et course : moto qui avance, heure d'arrivée, photo et prénom du chauffeur, modèle et plaque, Appeler, Annuler, partage du trajet | Moto qui avance et heure d'arrivée : **oui** (`rideLocations`, `/api/rides/tracking-route`, M3b). Le reste : **non** | **Fiche chauffeur publique** écrite par le serveur sur la course à l'acceptation (prénom, photo, modèle, couleur, plaque) : le client ne lit pas `drivers/` ; **photo de profil chauffeur** à créer (dépôt depuis l'appli Chauffeur, validation admin) ; **appel** : numéro du chauffeur exposé ou numéro masqué (choix) ; **annulation client** (route + règles de frais) ; **lien de partage** à jeton, expirant à la fin de la course, page web publique sans données perso |
| 6 | Notifications : chauffeur trouvé, arrivé, course terminée avec le reçu | Chauffeur trouvé, en route, arrivé, démarrée, terminée : **oui** (`notifyRideStatus`, `app: "client"`) | Le **reçu** : le montant définitif n'existe qu'après l'**encaissement manuel par l'admin** (`/api/capture-payment`) → notification « reçu disponible » à l'encaissement, ou encaissement automatique en fin de course (tunnel de paiement, à trancher) |
| 7 | Note de 1 à 5 étoiles, commentaire facultatif, reçu par e-mail | Non (seul un e-mail d'avis Google existe, envoyé par le webhook) | Collection `ratings` écrite par une route serveur (une note par course, client de la course seulement) ; affichage admin ; e-mail de reçu (Resend) |
| 8 | Mes courses : historique, à venir, reçus et **factures téléchargeables** | Historique et à venir : oui. Reçus / factures : **non** (PDF généré côté admin seulement) | Route serveur de **reçu / facture PDF** pour le client de la course (numérotation, mentions légales, TVA) → **question au comptable** (qui facture : Izymoto ou le chauffeur par mandat) |
| 9 | Mettre en avant Gold Wing, équipement fourni, rapidité | Oui (contenu de l'appli) | Rien côté serveur. Affirmations à vérifier (flotte réelle, voir questions) |
| 10 | Inscription courte : Apple, Google ou e-mail, puis le téléphone | Oui (socle mobile + profil `users/{uid}` avec `phoneNumber`, règles actuelles) | Rien si le téléphone est simplement saisi ; vérification par **SMS** = Firebase Phone Auth (payant par SMS) → à trancher |

## 5. Parcours écran par écran

1. **Démarrage** : logo, contrôle de configuration ; session reprise si déjà connecté.
2. **Bienvenue** (premier lancement) : 2-3 visuels courts (Gold Wing, équipement fourni, rapidité), « Continuer ».
3. **Connexion / inscription** : Apple (iPhone), Google, e-mail ; création de compte dans la foulée.
4. **Téléphone** : saisie du numéro (indicatif +33 par défaut), puis accès direct à l'accueil. Prénom et nom pris du compte Apple / Google, sinon demandés ici.
5. **Autorisations** : position (« pour vous localiser au départ ») et notifications (« pour suivre votre chauffeur »), chacune expliquée avant la demande système.
6. **Accueil** : carte plein écran centrée sur le client, barre « Où allez-vous ? », puces Domicile / Travail / CDG / Orly / gares ; menu (Mes courses, Paiement, Lieux, Aide, Compte).
7. **Recherche d'adresse** : départ prérempli par la position (modifiable), destination ; dernières adresses, lieux enregistrés, raccourcis, résultats Google Places.
8. **Proposition** : itinéraire tracé, **prix ferme**, durée estimée ; sélecteur « Maintenant / Plus tard » (date et heure) ; ligne paiement (Apple Pay, Google Pay, carte par défaut, portefeuille) ; options (bagages, note au chauffeur) ; gros bouton **« Commander »**. Hors forfait : « Demander un devis ».
9. **Paiement** (si nécessaire) : feuille native Stripe en un geste (empreinte, 3-D Secure si demandé).
10. **Recherche d'un chauffeur** : carte, animation, « Annuler » ; notification quand un chauffeur accepte.
11. **Chauffeur en route** : moto qui avance, heure d'arrivée mise à jour ; carte chauffeur (photo, prénom, modèle, couleur, plaque) ; Appeler, Annuler, Partager le trajet.
12. **Chauffeur arrivé** : bandeau « Votre chauffeur est arrivé », rappel équipement fourni ; minutes d'attente gratuites.
13. **En course** : itinéraire, heure d'arrivée à destination, Partager le trajet, Aide / urgence.
14. **Fin de course** : récapitulatif (trajet, prix), **note 1 à 5 étoiles**, commentaire facultatif, « Envoyer » ; reçu par e-mail.
15. **Mes courses** : onglets « À venir » et « Passées » ; détail d'une course (carte, chauffeur, montant, statut de paiement), **reçu / facture PDF**, « Recommander ».
16. **Paiement** : cartes enregistrées, carte par défaut, Apple Pay / Google Pay, solde du portefeuille.
17. **Lieux enregistrés** : Domicile, Travail, autres.
18. **Compte et aide** : profil, téléphone, notifications, aide (appel, e-mail), politique de confidentialité, déconnexion, suppression du compte.
19. **Réservation à l'avance confirmée** (variante de 10) : récapitulatif, rappel la veille ou 1 h avant, modifiable / annulable selon la règle d'annulation.

## 6. Lots (révisés le 2026-12-15)

La vision ajoute du serveur : la fiche chauffeur publique, l'annulation, le partage, la note, les reçus, la carte enregistrée, le devis instantané. Le lot serveur unique M4a est scindé, et deux lots appli s'ajoutent. Le budget entreprise reste en v1.1 prioritaire (D-025).

| Lot | Objectif | Classement | Critères de validation |
| --- | --- | --- | --- |
| **M4-0** | Cadrage (fait) | — | porte 1 (D-025, D-027) |
| **M4a1** serveur paiement | E-mail de confirmation par le serveur ; paramètres PaymentSheet ; **carte enregistrée par défaut** ; encaissement / reçu (selon décision) | SENSIBLE (argent, tunnel de paiement) | tests API émulateur ; prix et empreinte inchangés ; carte réutilisée sans ressaisie (cartes de test) ; un e-mail par réservation ; staging d'abord |
| **M4a2** serveur course client | Devis instantané (prix + itinéraire + durée) ; fiche chauffeur publique sur la course ; annulation client ; lien de partage ; notes ; reçu / facture PDF ; lieux enregistrés (règles) | SENSIBLE (données perso, règles) | tests règles et API ; le client ne lit que la fiche publique de **son** chauffeur et **sa** course ; lien de partage mort après la course ; une note par course |
| **M3g** appli Chauffeur | Photo de profil du chauffeur (dépôt, validation admin) | SENSIBLE (données perso) | photo visible du client de la course seulement ; refus admin possible |
| **M4b** socle Client | Variantes, garde-fou, connexion Apple / Google / e-mail, téléphone, autorisations, notifications, compte, suppression | SENSIBLE (auth) | build `preview` staging ; inscription en moins d'une minute ; compte lisible sur le web ; suppression complète |
| **M4c** accueil et commande | Carte, recherche, raccourcis, lieux, proposition (prix ferme, durée, maintenant / plus tard), devis hors forfait | SENSIBLE (argent) | prix identiques au web sur une grille ; 409 géré ; parcours « Uber » testé par un utilisateur sans explication |
| **M4d** paiement en un geste | PaymentSheet, Google Pay, Apple Pay (si compte prêt), carte par défaut, portefeuille, 3-D Secure | SENSIBLE (argent) | cartes de test (succès, refus, 3-D Secure) ; réservation identique au web dans l'admin |
| **M4e** attente et course | Recherche, chauffeur en route / arrivé / en course, carte chauffeur, Appeler, Annuler, Partager, notifications | SENSIBLE (données perso) | moto visible pour sa course seulement ; annulation conforme à la règle ; notifications à chaque étape |
| **M4f** après course et Mes courses | Note, reçu, historique, à venir, factures PDF, « Recommander » | SENSIBLE (données perso, comptable) | reçu et facture conformes (validés par le comptable) ; note enregistrée une fois |
| **M4g** portefeuille | Solde, historique ; recharge plus tard | SENSIBLE (argent) | solde identique au web |
| **v1.1** | Budget entreprise (prioritaire), recharge du portefeuille | SENSIBLE (argent) | à cadrer |
| **M5** | Publication (les deux applis) | LÉGER | acceptées par Apple et Google |

Ordre : M4a1 et M4a2 (serveur, utiles aussi au site) → M3g → M4b → M4c → M4d → M4e → M4f → M4g → M5. Tout démarre après la mise en production de l'appli Chauffeur (D-025).

## 7. Questions ouvertes

Réponses de la porte 1 du 2026-12-13 : D-025. Questions ouvertes après la vision du 2026-12-15 : voir le rapport et D-027.
