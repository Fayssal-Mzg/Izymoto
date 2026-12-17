# Journal des décisions — Izymoto

Une entrée par décision, datée, avec sa justification. Seul Fayssal ajoute, modifie ou annule une décision. Aucun agent ne modifie ce fichier de lui-même : un désaccord est remonté à Fayssal.

Document d'architecture de référence (non présent en local) : [Izymoto — Architecture BtoB & multi-profils](https://claude.ai/code/artifact/ab2f9c75-154f-4978-a609-a405148f0b31)

---

## D-001 — Architecture multi-profils : option A
**Date** : 2026-10-04 · **Statut** : validée

Base Firestore unique. Chaque donnée porte son propriétaire (utilisateur, entreprise, chauffeur). Les rôles sont inscrits dans le jeton Firebase (custom claims) et posés uniquement par le serveur. Toutes les écritures sensibles (argent, statut de course, rôles, rattachement entreprise) passent par le serveur. PostgreSQL est écarté pour l'instant.

**Pourquoi** : l'existant suit déjà ce modèle (collection `bookings` unique, entreprise résolue côté serveur). On durcit au lieu de reconstruire. Les collections ou projets séparés dupliqueraient le code sans gain de sécurité. Une migration PostgreSQL ne se justifie pas tant que les volumes BtoB restent faibles.

## D-002 — Paiement BtoB
**Date** : 2026-10-04 · **Statut** : validée

Au départ : portefeuille prépayé, ou carte de l'entreprise enregistrée. Ensuite : facture mensuelle avec prélèvement SEPA B2B, réservée aux entreprises validées (SIREN vérifié, plafond d'encours).

**Pourquoi** : le prépayé et la carte limitent le risque d'impayé tant que l'entreprise n'est pas vérifiée. La facture mensuelle est le standard attendu par les grands comptes.

## D-003 — Un chauffeur ne réserve pas comme client avec le même compte
**Date** : 2026-10-04 · **Statut** : validée

Le serveur refuse une course si le passager et le chauffeur sont la même personne, ou s'ils partagent le même téléphone ou le même moyen de paiement.

**Pourquoi** : éviter les accès croisés client/chauffeur et la fraude (courses fictives pour toucher la rémunération chauffeur).

## D-004 — Phase 0 prioritaire ; clé de service Firebase classée CRITIQUE
**Date** : 2026-10-04 · **Statut** : validée

La phase 0 (correctifs de sécurité) passe avant toute nouvelle fonctionnalité. Pour la clé de service présente dans `public/` :
- [x] copie de `public/` supprimée (2026-10-04) ;
- [x] historique git contrôlé : jamais commitée (2026-10-04) ;
- [x] URL en production contrôlée : 404 (2026-10-04) ;
- [ ] nouvelle clé générée et placée dans les variables d'environnement Vercel et `.env.local` ;
- [ ] ancienne clé (`fc0a60…`) révoquée dans la console Google Cloud, après test de la nouvelle ;
- [ ] journaux d'audit GCP vérifiés pour l'ancienne clé ;
- [ ] dossier `.secrets/` retiré du projet.

**Pourquoi** : une clé de service donne un accès total à la base, en contournant toutes les règles.

## D-005 — Deux applis mobiles séparées ; administration entreprise sur le web
**Date** : 2026-10-04 · **Statut** : validée

Une appli Client (particulier et collaborateur, choix perso/pro) et une appli Chauffeur. L'administration entreprise (membres, budgets, factures) reste sur le web.

**Pourquoi** : standard du secteur, et revue App Store facilitée (la géolocalisation en arrière-plan n'existe que dans l'appli Chauffeur).

## D-006 — Pas de modification des règles Firestore sans tests sur l'émulateur
**Date** : 2026-10-04 · **Statut** : validée

Aucune modification de `firestore.rules` avant que les tests des règles sur l'émulateur Firebase soient en place et passent.

**Pourquoi** : un resserrement non testé peut couper l'accès de l'espace chauffeur en production, et une isolation non testée n'est pas prouvée.

## D-007 — Équipe d'agents progressive et chaîne de décision
**Date** : 2026-10-04 · **Statut** : validée

Le chef de projet est la session principale. Fayssal valide le plan (porte 1) et le résultat (porte 2). Agents actifs en phase 0 : `dev-fullstack`, `securite-reviewer`, `qa-tests`. Les agents suivants sont ajoutés plus tard, si la chaîne a fait ses preuves :
- phases 2-3 : `paiements-stripe` (portefeuilles, Stripe, factures, Factur-X), `conformite-juridique` (signale, ne valide pas : RGPD, mentions de facture, CGV, réglementation taxi moto), `produit-btob` (parcours et textes pour dirigeants et services achats) ;
- phase 4 : `mobile-expo` (avancé au lot M1, voir D-018).

Les rapports à Fayssal font 10 lignes au maximum. Les rapports détaillés des agents sont conservés dans `docs/rapports/`.

**Pourquoi** : tester la chaîne avec le minimum d'agents avant de l'alourdir.

## D-008 — Preuves automatiques avant tout passage en production
**Date** : 2026-10-04 · **Statut** : validée

- Une CI GitHub Actions lance, à chaque pull request, la vérification des types TypeScript et les tests des règles sur l'émulateur. Rien ne passe en production si la CI est rouge.
- Fayssal teste lui-même le déploiement de prévisualisation Vercel de chaque lot avant de valider.
- Avant de démarcher des grands comptes : audit de sécurité réalisé par un humain (prestataire), en vue des questionnaires sécurité des services achats.

**Pourquoi** : le « VALIDÉ » d'un agent reste un avis ; un test qui passe est une preuve.

## D-009 — Lanceur de tests : Vitest
**Date** : 2026-10-04 · **Statut** : validée

Vitest, avec `@firebase/rules-unit-testing` pour les règles Firestore sur l'émulateur (projectId `demo-izymoto`). Les tests vivent dans `tests/`.

**Pourquoi** : léger, compatible TypeScript sans configuration lourde, adapté aux tests des règles et des routes API.

## D-010 — Pool visible en entier par les chauffeurs validés (acceptation temporaire)
**Date** : 2026-10-05 · **Statut** : **close** par le lot 2.1 (voir D-014) · **Échéance** : 2026-10-31

Les courses à prendre (`bookings` en `awaiting_driver`) restent lisibles en entier, données personnelles du passager comprises, par les chauffeurs validés. C'est un écart temporaire au tableau « Qui voit quoi » (« version sans données perso »). La collection `ridePool` (version sans données personnelles, écrite par le serveur) est le premier lot de la phase 2.

**Pourquoi** : les règles Firestore ne savent pas masquer des champs ; les règles du lot 0.5 réduisent déjà l'exposition (avant : tout compte connecté lisait le pool).

## D-011 — Décisions provisoires de la phase 0 validées
**Date** : 2026-10-05 · **Statut** : validée (porte 2, phase 0)

Validées telles quelles :
- devis d'un invité (non connecté) envoyé à l'admin seulement, jamais à l'adresse saisie ;
- trajet hors forfait payable uniquement sur devis ;
- zone tarifaire déterminée par le code postal (un seul code postal exigé ; un pôle n'est retenu que si mot-clé et code postal concordent) ;
- option priorité obligatoire pour une course à moins de 1 h 15 ;
- course payée par carte créée directement au statut `awaiting_driver` ;
- libération automatique de l'empreinte carte en cas d'écart de prix ou de course ;
- retrait d'un membre d'entreprise = révocation de toutes ses sessions.

**Pourquoi** : options les plus prudentes retenues pendant la phase 0 (voir `docs/RAPPORT-PHASE-0.md`).

## D-012 — Suites à planifier issues de la phase 0
**Date** : 2026-10-05 · **Statut** : validée (porte 2, phase 0)

- Phase 1, prioritaire : envoi de l'email de vérification à l'inscription.
- Phase 1 : distance calculée côté serveur, pour rouvrir le paiement en ligne du hors forfait.
- Phase 1 : journal d'audit des actions sensibles.
- Phase 1 : restriction du CORS de `vercel.json`.
- Phase 1 : mise en cohérence des prix affichés avec la grille tarifaire.
- Phase 3 : choix perso/pro du collaborateur au moment de réserver.

## D-013 — Empreinte différée des courses réservées à l'avance (lot 1.1)
**Date** : 2026-10-13 · **Statut** : validée (porte 1 et arbitrages de la relecture sécurité)

- Course à 5 jours ou plus : la carte est enregistrée à la réservation (3-D Secure) et l'empreinte est posée automatiquement 3 jours avant le départ. Moins de 5 jours : empreinte immédiate, inchangée. Paiement hybride refusé au-delà de 5 jours.
- Empreinte refusée (« action_required ») : e-mail au client avec une page de confirmation, alerte e-mail à l'admin et badge « Paiement à confirmer », nouvelle tentative chaque matin. **La course reste dans le pool des chauffeurs ; à J-1 sans confirmation, c'est l'admin qui décide** (appel du client ou annulation). Pas de retrait ni d'annulation automatique.
- Au-delà d'un jour après le départ, ou si la course est terminée sans empreinte, les tentatives s'arrêtent (« failed »).
- **La carte reste enregistrée après la course** (pas de détachement) ; le texte d'accord le dit (« pour cette course et mes prochaines réservations ») et indique que la suppression se demande à contact@izymoto.com. La réutilisation d'une carte enregistrée à l'écran n'est pas encore proposée.
- Seul le serveur crée les réservations `deferred_<seti>` (règle Firestore).

**Pourquoi** : une empreinte n'est valable que 7 jours ; l'autorisation prolongée (30 jours) est réservée à la tarification IC+. Laisser la décision à l'admin à J-1 évite d'annuler une course qu'un simple appel au client peut sauver. Accepté par Fayssal : une course peut être réalisée sans empreinte si personne n'agit (risque d'impayé tracé par l'alerte admin).

## D-014 — Pool sans données personnelles et coordonnées du passager pendant la course seulement (lot 2.1)
**Date** : 2026-10-13 · **Statut** : validée (porte 1)

- Courses à prendre : collection `ridePool` écrite par le serveur ; le chauffeur validé **en service** n'y voit que la **zone** (pôle, arrondissement de Paris, ou département hors Paris, d'après une table fermée), la date, la distance, le prix et sa part — jamais nom, téléphone, e-mail, notes ni adresse exacte.
- Coordonnées du passager (adresse exacte, téléphone) : lisibles par le chauffeur assigné et validé **pendant la course uniquement** (attribuée / en cours). Ensuite, son historique est une copie réduite (`driverRides`) : zones, date, statut, gains.
- Accepter / démarrer / terminer / libérer et les changements de statut de l'admin passent par le serveur (transaction, journal `auditLogs`). D-003 vérifié aussi sur le téléphone ; la comparaison du **moyen de paiement** (empreinte de carte Stripe) fera l'objet d'un **lot dédié** (décision de Fayssal, 2026-10-14).
- Admin : une course dont l'empreinte est active s'annule par « Annuler le hold » ; une course déjà payée ne s'annule qu'après confirmation du remboursement ; une course au paiement actif ne se supprime pas.

**Pourquoi** : tableau « Qui voit quoi » ; fin de l'écart D-010 avant son échéance ; prérequis de l'appli Chauffeur.

## D-015 — Applis mobiles : technologie, ordre, comptes, position
**Date** : 2026-10-13 · **Statut** : validée (porte 1, plan `docs/plans/2026-10-13-applis-mobiles.md`)

Expo / React Native (TypeScript) ; appli **Chauffeur d'abord**, Client ensuite ; comptes Apple Developer et Google Play **au nom de la société IZYMOTO** (D-U-N-S) ; appli Chauffeur v1 **avec position en arrière-plan** (en service / en course seulement, dernière position sans historique, visible de l'admin et du client de la course acceptée). Prérequis serveur (lot M2) : pool sans données perso (D-014), suppression de compte complète (solde positif → refus et remboursement via contact@izymoto.com ; courses passées pseudonymisées et conservées), notifications push.

## D-016 — Suppression de compte : ce qui est effacé, ce qui est conservé (lot 2.2)
**Date** : 2026-10-14 · **Statut** : validée (porte 1 M2 + arbitrage de la relecture sécurité)

- Effacés : profil, portefeuille (solde nul exigé), client Stripe et cartes enregistrées, fiche chauffeur (réduite au statut « supprimé »), IBAN et pièces, historique chauffeur, invitations entreprise le concernant ; le compte de connexion en dernier.
- Pseudonymisés (pseudonyme aléatoire) et conservés pour la comptabilité : courses (liste blanche : montants, dates, statuts, références de paiement, zones), devis invités envoyés avec son e-mail, mouvements de portefeuille, verrous de paiement, journal d'audit.
- **Factures émises : conservées telles quelles (obligation comptable, 10 ans)**, y compris nom et e-mail — **à faire confirmer par le comptable** et à mentionner dans la politique de confidentialité.
- Données détenues par des tiers (Stripe : paiements et données de facturation ; Resend : e-mails envoyés) : non effacées par Izymoto, conservées par ces prestataires selon leurs propres obligations.
- Refus : course en cours ou à venir, course chauffeur non encore encaissée, solde positif, société avec collaborateurs ou solde ; un compte administrateur ne se supprime pas lui-même et un admin ne supprime pas un autre admin.

## D-017 — Notifications push, socle (lot 2.3, M2c)
**Date** : 2026-10-21 · **Statut** : validée (porte 1, cadrage M2c de `docs/plans/2026-10-13-lot-M2-prerequis-serveur.md`)

- Envoi vers Expo par appel HTTP direct (`fetch`), sans nouvelle dépendance.
- « Chauffeur en route » couvert par la notification d'acceptation ; le statut `on_the_way` attend M3b (position en arrière-plan).
- « Nouvelle course » envoyée à tous les chauffeurs validés en service, sans filtrage par zone.
- `EXPO_ACCESS_TOKEN` obligatoire en production, créé par Fayssal dans le compte Expo de la société (M0) et ajouté aux variables Vercel avant la mise en production ; les tests n'en ont pas besoin.
- Jetons d'appareil à mentionner dans la politique de confidentialité (prérequis stores n° 4).

## D-018 — Socle mobile et « Se connecter avec Apple » (lot M1)
**Date** : 2026-12-08 · **Statut** : validée (porte 1, cadrage `docs/plans/2026-12-08-lot-M1-socle-mobile.md`, options recommandées retenues)

- Deux sous-lots : **M1a** (Apple sur le web + serveur) puis **M1b** (socle `mobile/` + appli Chauffeur minimale), chacun sur sa branche.
- `mobile/` autonome : espaces de travail `apps/chauffeur` (M1), `apps/client` (M4), `packages/shared` ; un seul code iOS/Android par appli.
- SDK JavaScript Firebase dans l'appli ; Google via `@react-native-google-signin/google-signin` ; Apple sur iPhone et web uniquement, pas sur Android.
- Révocation des jetons Apple à la suppression côté appareil, sans nouveau secret serveur ; un échec ne bloque pas la suppression et est journalisé. Web : `revokeAccessToken`. Appli iPhone (option A, décision de Fayssal du 2026-12-08) : appel direct de l'API Firebase `accounts:revokeToken` avec le code d'autorisation Apple, le SDK JS ne sachant révoquer qu'un jeton d'accès. Le résultat journalisé (`appleRevocation`) est déclaré par l'appareil, non vérifié par le serveur : ce n'est pas une preuve de révocation.
- L'appli Chauffeur ne crée aucun profil : compte sans rôle `driver` → information, lien vers l'inscription web, suppression possible.
- Compilations `production` / TestFlight sur le projet Firebase de production ; `development` / `preview` sur staging.
- `expo-updates` activé dès M1, un canal par profil.
- Agent `mobile-expo` créé dès M1 (avance la phase 4 de D-007).

## D-019 — Reliquats de sécurité relevés en M1a (lot 2.4)
**Date** : 2026-12-08 · **Statut** : validée (porte 1, cadrage `docs/plans/2026-12-08-lot-2.4-reliquats-securite.md`, options recommandées retenues)

- Route de diagnostic `/api/limova/ping` supprimée (exposait sans connexion les conversations du chatbot) ; un diagnostic Limova futur se fait en local ou derrière `requireAdmin`.
- En-têtes CORS globaux de `vercel.json` supprimés (aucun appelant légitime ; une ouverture future se fera route par route, vers une origine précise). Répond au point CORS de D-012.
- `redirectTo` validé par une fonction unique (chemin interne, même origine), utilisée par `/connexion` et `/inscription`.
- Rôle `driver` posé par le client dans `users/{uid}` : **voulu** (inscription chauffeur d'un compte existant) ; il n'ouvre que l'affichage de l'espace chauffeur, les données exigent `drivers/{uid}.status == "active"` posé par l'admin.
- Fusion après M1a (même fichier `app/connexion/page.tsx`).

## D-020 — Appli Chauffeur v1 (lot M3)
**Date** : 2026-12-09 · **Statut** : validée (porte 1, cadrage `docs/plans/2026-12-09-lot-M3-appli-chauffeur.md`, choix de Fayssal)

- « En service / hors service » et envoi des documents depuis l'appli **par routes serveur** (sous-lot **M3a**, `dev-fullstack`, avant l'appli) ; l'appli n'écrit ni `drivers/{uid}` ni Storage.
- Envoi des documents ouvert aux chauffeurs `active` et `pending` ; l'appli ne crée aucune fiche (D-018).
- Remplacement d'un document déjà présent **refusé** pour un chauffeur `active` ; il contacte Izymoto.
- Formats acceptés dans l'appli : photos (JPEG compressé) **et PDF**.
- Signature des mises à jour `expo-updates` **reportée** après M3 (nouvelle compilation native requise à l'activation).
- Risque « détournement de jeton push » (lot 2.3) **non accepté** : lot serveur dédié sur la propriété des jetons, avant M3.
- Branche `lot/M3-appli-chauffeur` créée depuis `main` après fusion de M1a/M1b.

## D-021 — Routes serveur chauffeur (lot M3a)
**Date** : 2026-12-10 · **Statut** : validée (porte 1, cadrage `docs/plans/2026-12-09-lot-M3a-routes-serveur-chauffeur.md`, options recommandées retenues)

- Dépôt des documents par **URL signée** émise par le serveur (5 min, type et taille imposés), puis finalisation serveur avec vérification du contenu réel (octets magiques) ; limite 10 Mo conservée. Précise D-020 : l'appli envoie les octets, mais uniquement vers l'adresse fixée par le serveur.
- Lecture des documents par **lien signé de 5 min** via route, dans M3a ; chaque consultation admin journalisée ; plus d'URL à jeton.
- **Règles modifiées (accord explicite de Fayssal)** : `availability` et `documents` retirés des écritures client dans `firestore.rules` ; plus de dépôt ni de suppression client dans `storage.rules` ; le web chauffeur passe sur les routes. Tests sur l'émulateur obligatoires (D-006).
- Passage hors service autorisé pendant une course ; `offline` accepté pour toute fiche, `online` réservé aux chauffeurs `active`.
- Jetons de téléchargement des documents existants révoqués par un script ponctuel lancé par Fayssal.
- Remplacement par un chauffeur `pending` : l'ancien fichier est supprimé.
- Accès client à `drivers/` entièrement fermé dans `storage.rules` — lecture, écriture et suppression, admin compris (décision de Fayssal du 2026-12-11) : accès uniquement par les routes à URL signée, journalisées pour l'admin ; ne pas ouvrir ces fichiers depuis la console Firebase (création possible d'un jeton de téléchargement).

## D-022 — Propriété des jetons de notification (lot 2.5)
**Date** : 2026-12-10 · **Statut** : validée (porte 1, cadrage `docs/plans/2026-12-09-lot-2.5-jetons-push.md`, options recommandées retenues)

- **Preuve de possession pour les seules réattributions** : un jeton détenu par un autre compte n'est transféré qu'après renvoi d'un défi envoyé au téléphone (route `/api/push/verify`, défi à usage unique, 10 min, plafonds par compte et par jeton).
- Défi envoyé par une notification visible au texte neutre, masquée au premier plan (pas de compilation native supplémentaire).
- Partie appli livrée dans M3 ; avant M3, un changement de compte sans déconnexion laisse le nouveau compte sans notifications sur ce téléphone (accepté en phase TestFlight interne).
- Pas d'alerte admin : le journal d'audit suffit.
- Expo injoignable : réponse normale (202), réessai au prochain retour au premier plan, aucune réattribution.
- Branche `lot/2.5-jetons-push` depuis `main`, en parallèle de M3a.
- Suppression de compte : les défis du compte sont **pseudonymisés** (uid retiré, jeton effacé) au lieu d'être supprimés, pour qu'ils continuent de compter dans les plafonds par jeton jusqu'à leur purge (24 h) ; ils ne sont plus vérifiables. Écart au critère « aucun `pushChallenges` du compte » du cadrage, accepté par Fayssal le 2026-12-11.

## D-023 — Feuille de route de l'appli Chauffeur et mode autonome
**Date** : 2026-12-12 · **Statut** : validée (porte 1 pour chaque lot listé, feuille de route `docs/plans/2026-12-12-appli-chauffeur-feuille-de-route.md`, recommandations retenues)

- Ordre : **M3** (MVP) → **M3b** (position) → **M3d** (en route / arrivé) → **M3c** (documents) → **M3e** (gains) → **M3f** (notifications d'annulation et de rappel). Le périmètre « documents » du cadrage M3 (D-020) passe dans M3c.
- Offres en **liste** (pas de carte) ; refuser une offre = **masquage local** ; gains affichés comme « **gains estimés** » (parts chauffeur), historique des paiements après Stripe Connect ; **IBAN non modifiable dans l'appli** (lot dédié « IBAN journalisé » avant les versements).
- Position (M3b) : toutes les **3 à 5 s pendant la course seulement** (de l'acceptation à la fin), filtre de distance, **dernière position uniquement** ; seul le chauffeur assigné écrit, seul le client de la course lit ; marqueur fluide côté client (interpolation + cap) ; itinéraire calculé une fois à l'acceptation puis recalculé en cas de déviation nette ; heure d'arrivée calculée localement. Calage sur la route : non. Carte des chauffeurs autour du client : hors périmètre. Lien de partage du suivi : option évaluée en fin de M3b.
- Librairies autorisées : `expo-location`, `expo-task-manager`, `expo-image-picker`, `expo-image-manipulator`, `expo-document-picker`. Aucune autre sans accord.
- Tests sur **staging** uniquement ; le compte de test de production n'est jamais mis en ligne.
- M3b : écriture directe de `rideLocations/{bookingId}` par l'appli du chauffeur assigné (seul écart à D-020, règles strictes) ; partage maintenu si le chauffeur passe hors service pendant une course ; webhook Stripe non modifié (purge quotidienne).
- M3b : fenêtre de partage imposée par le serveur et les règles via `trackingOpensAt` (60 min avant le départ, écrit à l'acceptation).
- M3d : étapes « en route » / « arrivé » par dates serveur (`driverEnRouteAt`, `driverArrivedAt`), sans nouveau statut (le `on_the_way` de D-017) ; « en route » n'ouvre pas le partage de position avant la fenêtre de 60 min (constante, décision de Fayssal attendue).
- **Mode autonome** (2026-12-12) : branches de lot empilées sur une branche d'intégration locale (`integration/M3-base` = main + #11 + #13 + #14), commits locaux autorisés, règles Firestore/Storage modifiables sur ces branches sous condition (relecture `securite-reviewer`, tests émulateur verts, signalement dans le rapport) ; ni push, ni déploiement, ni fusion. Journal : `docs/rapports/journal-autonome.md`.
- 2026-12-13 : Accord de Fayssal : expo-file-system ajouté au lot M3c, uniquement pour effacer les fichiers temporaires des documents après envoi (données sensibles).

## D-024 — Lecture de l'IBAN complet par l'admin sans journal (acceptation temporaire)
**Date** : 2026-12-13 · **Statut** : **écart temporaire**, décision de Fayssal · **Échéance** : avant le premier versement aux chauffeurs

Le lot « IBAN journalisé » fait passer toute **écriture** de l'IBAN (chauffeur et admin) par des routes serveur journalisées, et l'affichage complet dans la fiche admin par une lecture journalisée (`admin.bank.read`). En revanche, l'IBAN complet reste stocké dans `drivers/{uid}.bank.iban`, que l'admin lit en direct : la liste des chauffeurs et la fiche admin le téléchargent pour **tous** les chauffeurs, et la console Firebase l'affiche, **sans entrée de journal**. C'est un écart temporaire au tableau « Qui voit quoi » (« Oui, journalisé »).

Fin de l'écart : lot dédié qui déplace l'IBAN complet dans une collection lisible par le serveur seul et ne laisse dans `drivers/{uid}` qu'une forme masquée (adapte la lecture de « Mes gains » dans l'appli Chauffeur). À cadrer avec le choix des versements (manuels ou Stripe Connect).

**Pourquoi** : les règles Firestore ne savent pas masquer un champ ; aucun versement n'existe encore ; le lot « IBAN journalisé » ferme déjà l'écriture non journalisée, le risque le plus direct (détournement des versements).

## D-025 — Appli Client : périmètre, choix et calendrier (lot M4)
**Date** : 2026-12-13 · **Statut** : validée (porte 1, cadrage `docs/plans/2026-12-13-appli-client-feuille-de-route.md`, réponses de Fayssal)

- **v1** : compte (e-mail, Google, Apple) avec **création de compte dans l'appli**, réservation au forfait, devis, paiement natif Stripe (carte, empreinte immédiate ou différée, portefeuille et paiement mixte, 3-D Secure), mes courses, suivi en direct, notifications de suivi, suppression de compte.
- **Google Pay en v1** ; **Apple Pay en v1 si le compte Apple de la société est prêt à temps**, sinon en v1.1 sans bloquer le reste.
- **v1.1, en priorité** : réservation d'un collaborateur sur le **budget de son entreprise** (clientèle principale). Plus tard : recharge du portefeuille dans l'appli, carte réutilisable, annulation, factures client, mise à disposition.
- Dépendances autorisées : `@stripe/stripe-react-native`, `react-native-maps`.
- Prix : `lib/pricing` déplacé dans un **paquet partagé avec test de parité** ; l'appli **affiche seulement** le prix, le serveur **recalcule toujours** le montant débité.
- E-mail de confirmation de réservation **envoyé par le serveur** (Resend) pour le site et l'appli, à la place d'EmailJS, testé d'abord sur staging.
- **Calendrier** : M4 démarre **après** la recette staging, le test 7 (M3f), la fusion et la mise en production de l'appli Chauffeur. D'ici là, **aucune modification du tunnel de paiement**.
- Le projet Expo `izymoto-client` est créé par Fayssal le moment venu.

## D-026 — Appli Chauffeur : profil modifiable et motif de refus dans un lot à part
**Date** : 2026-12-13 · **Statut** : validée (décision de Fayssal pendant le lot M3c)

La modification du profil (identité, moto) dans l'appli et l'affichage de l'état « refusé » ou « suspendu » **avec son motif** ne font pas partie de la v1 de l'appli Chauffeur : lot dédié, plus tard. En attendant, l'appli affiche un message générique et renvoie vers le site et l'aide.

## D-027 — Appli Client : ergonomie des applis VTC (vision du 2026-12-15)
**Date** : 2026-12-15 · **Statut** : validée pour la vision (décision de Fayssal) ; ajouts serveur en attente de porte 1 (plan `docs/plans/2026-12-13-appli-client-feuille-de-route.md`, sections 4 à 6)

- L'appli Client reprend les fonctions du site avec l'ergonomie d'Uber, Bolt ou G7 : accueil = carte plein écran et barre « Où allez-vous ? » ; lieux enregistrés, dernières adresses, raccourcis CDG / Orly / gares ; prix ferme, durée et un seul bouton « Commander », « maintenant / plus tard » sur le même écran ; paiement en un geste (Apple Pay, Google Pay, carte enregistrée par défaut) ; suivi de la moto, heure d'arrivée, carte chauffeur (photo, prénom, modèle, plaque), Appeler, Annuler, partage du trajet ; notifications à chaque étape ; note de 1 à 5 étoiles et reçu par e-mail ; Mes courses avec reçus et factures téléchargeables ; mise en avant de la Gold Wing, de l'équipement fourni et de la rapidité ; inscription courte (Apple, Google ou e-mail, puis téléphone).
- Ajouts serveur identifiés : devis instantané avec itinéraire, carte enregistrée par défaut, fiche chauffeur publique sur la course, photo de profil chauffeur, annulation client, lien de partage, notes, reçus et factures PDF, lieux enregistrés (règles). Lots révisés : M4a1, M4a2, M3g, M4b à M4g, M5.
- Le code de M4 démarre après la mise en production de l'appli Chauffeur ; pas de modification du serveur, des règles ni du tunnel de paiement d'ici là (D-025).

## D-028 — Appli Client : réponses de Fayssal sur prix, annulation, notes, paiement (2026-12-15)
**Date** : 2026-12-15 · **Statut** : validée (réponses de Fayssal ; détail et conséquences : plan M4, section 7)

- Promesse commerciale : « **moto premium grand tourisme** », sans citer de modèle ; vrai modèle et plaque affichés après acceptation.
- **Supplément priorité de 20 €** gardé pour un départ immédiat, **paramétrable** côté serveur (montant, désactivation) ; même prix sur le site et dans l'appli.
- Hors forfait : **prix ferme** affiché et **commande directe** ; devis réservé aux cas spéciaux (longue distance, mise à disposition, entreprises).
- **Annulation client** : immédiate gratuite 5 min après l'acceptation puis 10 € ; programmée gratuite jusqu'à 1 h avant puis 50 % du prix ; client absent : frais après 10 min d'attente sur place ; montants et délais **paramétrables**. Part du chauffeur : **80 %** (Izymoto 20 %), visible dans « Mes gains » (validé le 2026-12-15).
- Appel : **numéro masqué** prévu (Twilio), vrai numéro en v1.
- **Encaissement automatique** en fin de course avec reçu immédiat ; l'admin garde corriger / rembourser.
- Factures : en attente du comptable ; M4f en dépend.
- Partage du trajet : moto, plaque, heure d'arrivée, prénom du chauffeur, sans le nom du client, expiration en fin de course.
- Notes : moyenne sur les dernières courses visible du chauffeur sans l'auteur ; tout visible de l'admin ; avis Google proposé après 5 étoiles (`https://g.page/r/Cdn8LqQQF9TKEBM/review`) ; note des clients plus tard.
- **Client absent** après 10 min d'attente sur place : frais de **50 % du prix, minimum 10 €**, même partage 80 / 20, déclenchés par un bouton « client absent » dans l'appli Chauffeur, actif seulement après 10 min sur place (validé le 2026-12-15).
- **Vérification du téléphone par SMS** obligatoire à l'inscription, par **Firebase Authentication** ; dépendance **`@react-native-firebase/auth` autorisée** (2026-12-15). Envoi **limité aux numéros français** (règle de région SMS du projet Firebase) et **protection contre les abus** : nombre d'envois limité par numéro et par appareil (seuils paramétrables côté serveur), en plus de la vérification d'appareil de Firebase (Play Integrity / App Check).
- Rien n'est codé avant la mise en production de l'appli Chauffeur (D-025).

## D-029 — Calendrier : socle de l'appli Client (M4b) lancé tout de suite
**Date** : 2026-12-15 · **Statut** : validée (décision de Fayssal, modifie le calendrier de D-025)

- **M4b** (socle de l'appli Client) démarre **en parallèle de la recette Chauffeur**, sur la branche `lot/M4b-socle-client` partie de `lot/M3-recette`.
- **Aucune modification du serveur, des règles Firebase ni du tunnel de paiement** : M4a1, M4a2, M4c et M4d restent après la mise en production de l'appli Chauffeur.
- `packages/shared` : toute modification est **annoncée à Fayssal avant**, et l'appli Chauffeur et ses tests doivent rester intacts.
- La **recette Chauffeur reste prioritaire** : un bug remonté passe avant M4b.
- Découpage : **M4b1** (socle sans SMS : variantes staging/prod, garde-fou, connexion Apple / Google / e-mail, création du profil avec téléphone saisi, autorisations, notifications `app: "client"`, aide, compte, suppression) puis **M4b2** (vérification du téléphone par SMS, Firebase Authentication) ; M4b2 demande `@react-native-firebase/app` en plus de `@react-native-firebase/auth`, et les plafonds d'envoi par numéro et par appareil côté serveur attendent la fin du gel serveur.

## D-030 — Réponses de Fayssal du 2026-12-15 (appli Client, règle role, notification d'annulation)
**Date** : 2026-12-15 · **Statut** : validée (décisions de Fayssal)

- **Téléphone** : numéros étrangers acceptés dans l'appli Client (clientèle internationale des hôtels). SMS de vérification limités à une liste de pays (Europe, Royaume-Uni, États-Unis, pays du Golfe, Maroc — liste exacte proposée à Fayssal), avec les plafonds anti-abus de D-028.
- **Liens universels** de l'appli Client : en M4c.
- **`@react-native-firebase/app`** autorisé (en plus de `@react-native-firebase/auth`, M4b2).
- **D-003 précisé** : l'appli Client exclut seulement les comptes dont la fiche chauffeur est **active, en attente ou suspendue** (et les admins). Un **candidat refusé** (ou une fiche supprimée) peut devenir client.
- **Règle `role`** : un client ne peut plus se donner lui-même `role: "driver"` sans fiche chauffeur ; resserrement des règles Firestore **avant la mise en production de l'appli Chauffeur** (faille de sécurité), avec relecture sécurité et tests sur l'émulateur.
- **Vérification de l'e-mail** non bloquante : lien envoyé à la création du compte, commande possible tout de suite ; e-mail vérifié obligatoire seulement pour recevoir les **factures entreprise**.
- **Notification d'annulation (M3f)** : à **fiabiliser avant la mise en production** de l'appli Chauffeur (solution proposée à Fayssal).

## D-031 — Notification d'annulation fiabilisée, Vercel Pro, refus de candidature (2026-12-15)
**Date** : 2026-12-15 · **Statut** : validée (décisions de Fayssal)

- **`@vercel/functions`** autorisé (relances après la réponse avec `waitUntil`).
- **Vercel Pro** : Fayssal passe le projet en Pro (usage commercial) avant le push du lot de fiabilisation ; tâche de rattrapage des notifications toutes les 5 minutes.
- **Fiabilisation de la notification d'annulation (M3f)** avant la mise en production de l'appli Chauffeur : notification enregistrée dans `pushEvents` dans la même transaction que l'annulation, premier envoi immédiat (4 s max), relances après la réponse (2, 5, 15 s), rattrapage toutes les 5 min (5 tentatives max ou jusqu'à l'heure de départ).
- **Candidat refusé** : la règle `role` reste telle quelle (D-030) ; le refus d'une candidature par l'admin remet automatiquement `users/{uid}.role` à `client` (dans le même lot que le refus, écrit depuis l'espace admin du navigateur comme la validation ; une route serveur journalisée reste proposée avant la production), pour que le compte puisse utiliser l'appli Client et le site comme client.
- **Inscription chauffeur du site** : devenir candidat exige un clic explicite (« Devenir chauffeur ») ; ouvrir la page n'écrit plus rien.
- **Pas de recandidature automatique en v1** : seul l'admin réactive un candidat refusé ; `/chauffeur/inscription` affiche au refusé « Votre candidature n'a pas été retenue. Pour toute question : contact@izymoto.com ». La réactivation remet `role: driver`.
- **« Cet e-mail a déjà un compte »** conservé à l'inscription, avec « Se connecter » et « Mot de passe oublié » (message neutre).
- **Priorité** : après ce lot, plus de nouveau chantier avant la fin de la recette Chauffeur (la fiabilisation de la notification d'annulation attend, mais reste exigée avant la mise en production).

## D-032 — Développement complet de l'appli Client lancé maintenant (2026-12-16)
**Date** : 2026-12-16 · **Statut** : validée (décision de Fayssal), remplace le calendrier de D-025 et D-029

- L'appli Client complète (modèle Uber, D-027 et D-028) est développée **tout de suite**, en parallèle de la recette Chauffeur, dans l'ordre M4a (serveur) → M4c → M4d → M4e → M4f (sans facturation, qui attend le comptable). Plan : `docs/plans/2026-12-16-appli-client-execution.md`.
- Les modifications du **serveur, des règles Firestore et du tunnel de paiement** nécessaires à l'appli sont autorisées **sur staging uniquement** (Firebase `izymoto-staging-1dec9`, Stripe test, prévisualisations Vercel). Aucun déploiement en production, aucune fusion dans `main`, aucune clé live.
- Chaque lot : sous-agents développement, QA (dont tests hostiles) et sécurité ; terminé seulement si QA et sécurité donnent VALIDÉ (avec ou sans réserves) ; rapport, décisions notées, suite Chauffeur relancée, APK Client de staging.
- Branche d'intégration `lot/M4-client` (= `lot/M3-recette` + socle M4b), poussée pour sa prévisualisation ; un lot = une branche partie d'elle.
- Pousser une branche autre que `main` pour obtenir une prévisualisation est autorisé.
- Arrêt et question à Fayssal pour tout ce qui coûte de l'argent ou crée un compte ou un service, tout ce qui est difficile à annuler. Décision métier non couverte : choix le plus proche d'Uber, noté **provisoire**, et on continue.
- La recette Chauffeur reste prioritaire.

**Choix provisoires (2026-12-16)** :
- Vérification du téléphone par SMS (D-028) : reportée tant que le coût et l'offre Firebase de staging ne sont pas validés ; la commande est possible avec un numéro non vérifié **sur staging seulement**.
- Photo du chauffeur : affichée si elle existe, sinon initiales (le dépôt de photo par le chauffeur, M3g, viendra plus tard). Bouton « client absent » dans l'appli Chauffeur : plus tard (M3g) ; la route serveur est prévue en M4a.
- Apple Pay : en attente du compte Apple Developer ; Google Pay en mode test.

## D-033 — Lot M4c (accueil et commande) : choix provisoires (2026-12-16)
**Date** : 2026-12-16 · **Statut** : validée par Fayssal le 2026-12-16

- **Liens universels** de l'appli Client : reportés de M4c (D-030) à M4e, avec le lien de partage et le retour de 3-D Secure.
- **Dernières adresses** : 10 au plus, gardées sur le téléphone par compte, non chiffrées (comme Uber), effacées à la déconnexion, à la suppression du compte et au changement de compte ; les lieux enregistrés n'y sont pas ajoutés.
- **Adresse de départ** : géocodage inverse par le serveur ; géocodeur du téléphone seulement si le service de cartes du serveur est indisponible.
- **« Commander » avant M4d** : la commande crée un PaymentIntent de test non confirmé, sans réservation. **Aucune compilation de production de l'appli Client avant M4d.**
- **Dépendances** ajoutées à l'appli Client : `react-native-maps` 1.29.11, `@stripe/stripe-react-native` 0.81.0, `expo-location` ~58.0.24 (D-025).

## D-034 — Google Maps, SMS, Apple Pay (2026-12-16)
**Date** : 2026-12-16 · **Statut** : validée (décisions de Fayssal)

- **Google Maps Platform** sur le projet staging : accepté, budget **20 €/mois** avec alertes et quotas journaliers bas (Fayssal). APIs : Maps SDK for Android, Places API (New), Routes API, Geocoding API. Deux clés restreintes : `GOOGLE_MAPS_ANDROID_API_KEY` (EAS, appli Client) et `GOOGLE_MAPS_SERVER_API_KEY` (Vercel Preview). Côté code : **cache serveur**, autocomplétion avec anti-rebond et **jeton de session Places**, pour limiter les appels.
- **SMS** : Firebase staging est en Blaze ; vérification du téléphone par SMS (Firebase Authentication) à faire maintenant (lot M4b2), avec la **liste de pays** (D-030) et les **plafonds d'envoi** par numéro et par appareil. Le choix provisoire de D-032 (commande sans numéro vérifié) tombe dès que M4b2 est en place.
- **Apple Pay** : plus tard (compte Apple en conversion au nom d'IZYMOTO-TAXI). **v1 = carte + Google Pay**.

## D-035 — Lot M4b2 (vérification du téléphone par SMS) : choix provisoires (2026-12-16)
**Date** : 2026-12-16 · **Statut** : provisoire (choix du chef, au plus près d'Uber), à valider par Fayssal

- **Le numéro n'est pas un moyen de connexion** : après vérification, le serveur le retire du compte Firebase Authentication (y compris si la confirmation échoue). « Vérifié » n'existe que dans le profil Firestore (`phoneVerified`, `phoneVerifiedNumber`), écrit par le serveur seul ; un numéro vérifié n'appartient qu'à un compte (le nouveau porteur le reprend, l'ancien perd la vérification).
- **Commande** : numéro vérifié obligatoire avant la première commande (l'appli renvoie vers la vérification ; le refus côté serveur est posé dans M4a). Un changement de numéro sur le site fait perdre la vérification.
- **Plafonds** : 60 s entre deux envois ; 3 par heure et 5 par jour par compte et numéro ; 5 par jour par appareil et par compte ; 10 par jour par adresse IP ; seuil global de 200 par jour (`PHONE_GLOBAL_DAILY_LIMIT`) qui déclenche une alerte dans les journaux et ne bloque que les comptes créés depuis moins de 24 h. Empreintes HMAC avec le secret serveur `PHONE_HASH_SECRET` (Vercel ; sans lui, envoi refusé), effacées à la suppression du compte.
- **Écart temporaire, staging seulement** : le serveur autorise l'envoi mais c'est Firebase qui envoie le SMS ; une appli modifiée qui appelle Firebase directement contourne ces plafonds. Parades d'ici là, à régler par Fayssal dans la console : régions SMS limitées à la liste D-030 (US seul pour +1 si possible), quota quotidien de SMS, alertes de budget, Play Integrity / reCAPTCHA. **À trancher avant la production et la publication sur les stores** : fonction bloquante Firebase (`beforeSmsSent`) ou risque accepté.
- **Régions SMS (2026-12-17, Fayssal)** : staging limité à FR, ES, GB et AE. **À faire à la mise en production** : sur le projet Firebase de production, autoriser les 42 pays de `lib/phone/countries.ts` (UE à 27, GB, CH, NO, IS, LI, MC, AD, US, AE, SA, QA, KW, BH, OM, MA).
- **Message neutre** pour un numéro déjà pris : « Impossible de vérifier ce numéro. Essayez un autre numéro ou contactez-nous. »
- **iOS** : non compilable tant que `expo-build-properties` (frameworks dynamiques) n'est pas autorisé et que `GOOGLE_SERVICE_INFO_PLIST` n'est pas fourni.

## D-036 — Lot M4a (serveur de l'appli Client) : choix provisoires (2026-12-16)
**Date** : 2026-12-16 · **Statut** : provisoire (choix du chef, au plus près d'Uber), à valider par Fayssal

- **Adresses** : le devis n'accepte que des références fournies par le serveur (lieu Google, résultat de géocodage inverse lié au compte et valable 1 h, raccourci) ; adresse et coordonnées enregistrées sont celles du serveur. Trajet refusé si la distance routière est < 0,9 × ou > 25 × + 10 km la ligne droite.
- **Course payée par l'entreprise** annulée ou client absent : remboursement automatique au solde de l'entreprise et au budget du membre (même période), jamais au portefeuille personnel ; paiement mixte → contact support.
- **Client absent** : attente comptée depuis le plus tardif de l'arrivée du chauffeur et de l'heure prévue ; chauffeur actif ; position de son téléphone de moins de 2 min à moins de 300 m du départ, journalisée. **Limite assumée** : cette position est déclarée par le téléphone du chauffeur (comme chez Uber) ; garde-fous : audit, plafond des frais, alerte admin à prévoir sur le taux de clients absents par chauffeur.
- **Téléphone du chauffeur** visible seulement à partir de « en route » ou de l'ouverture de la fenêtre de suivi ; après la course, fiche sans téléphone (prénom, moto, plaque).
- **Note du chauffeur** : notes individuelles côté serveur seulement ; publication toutes les 5 notes, moyenne arrondie à 0,1, nombre arrondi à la dizaine (« 10+ »), rien avant 10 notes.
- **E-mail de confirmation** sans la note libre du client.
- **Commande** refusée par le serveur sans numéro vérifié (D-035) ; le téléphone de la réservation est le numéro vérifié.
- **Google** : plafond de 3 000 appels par jour au total et 300 par compte (réglables par l'admin) ; au-delà, recherche d'adresse indisponible. Cache par instance (cache partagé en attente de Fayssal).
- **Empreinte sans confirmation de l'appli** : la réservation est créée à partir du webhook Stripe.
- **Clé Stripe live** refusée hors production pour l'appli Client.
- **Hors M4a, constaté** : l'annulation d'une course payée par l'entreprise par l'admin ne rembourse pas la société (antérieur) ; à traiter dans le lot de fiabilisation.

## D-037 — Lot M4d (paiement dans l'appli Client) : choix provisoires (2026-12-16)
**Date** : 2026-12-16 · **Statut** : provisoire (choix du chef, au plus près d'Uber), à valider par Fayssal

- **Moyens de paiement v1 de l'appli** : carte (enregistrée pour les courses suivantes) et Google Pay ; Apple Pay plus tard (D-034) ; **portefeuille et forfaits non proposés dans l'appli** en v1 (restent sur le site).
- **Empreinte** comme sur le site : capture manuelle par l'admin ; départ ≥ 5 jours = carte enregistrée, empreinte différée.
- **Reprise** : si l'appli est fermée pendant le paiement, la réservation est créée au lancement suivant ou par le webhook Stripe (`payment_intent.amount_capturable_updated`, `setup_intent.succeeded`, intents `source=client_app` seulement). Seul l'identifiant de commande est gardé sur le téléphone, par compte, effacé à la déconnexion.
- **Clés** : clé publiable de test obligatoire hors production, clé live obligatoire en production ; toute clé secrète refusée.
- **Retour 3-D Secure** par le schéma propre de l'appli en staging ; liens universels en M4e (une autre appli pourrait déclarer le même schéma : risque accepté en staging).
- **Constaté, à traiter avant production** : le webhook ne revérifie pas qu'un compte n'est pas devenu chauffeur ou admin entre le paiement et la réservation ; App Check absent sur `/api/client/*`.

## D-038 — Annulation automatique faute de chauffeur (2026-12-16)
**Date** : 2026-12-16 · **Statut** : validée par Fayssal le 2026-12-16

- **Course immédiate** : si aucun chauffeur n'a accepté **10 minutes** après la commande, la course est annulée automatiquement, **sans frais**, l'empreinte est libérée et le client est prévenu (« Aucun chauffeur disponible. Aucune somme n'est débitée. »).
- **Réservation à l'avance** : même règle si aucun chauffeur n'a accepté à l'**heure prévue** de départ.
- Une course expirée ne peut plus être acceptée par un chauffeur.

## D-039 — Lot M4e (attente et course) : choix provisoires (2026-12-16)
**Date** : 2026-12-16 · **Statut** : provisoire (choix du chef, au plus près d'Uber), à valider par Fayssal

- **Suivi** : un seul écran piloté par le statut (recherche, chauffeur trouvé, en route, arrivé, en course, terminée, annulée) ; position du chauffeur par sondage toutes les 5 s (pas d'abonnement Firestore), arrêt en arrière-plan ; pas de retour arrière pendant une course active ; reprise automatique de la course au lancement.
- **Annulation** : aperçu des frais puis confirmation ; le serveur refuse une annulation payante sans le montant confirmé (`fee_confirmation_required`).
- **Partage** : lien `/t/{jeton}` (256 bits) ; page publique limitée à 30 lectures par minute et par adresse IP ; « sa » course = jeton créé sur ce téléphone par ce compte ; le jeton figure dans les journaux d'accès (inhérent au lien).
- **Liens universels** : seul le paquet de l'environnement courant est déclaré ; empreinte de signature fournie par `ANDROID_CLIENT_SIGNING_CERT_SHA256`.
- **D-038 en Vercel Hobby** : expiration déclenchée à la lecture de la course par le client, à la tentative d'acceptation par un chauffeur et par une tâche quotidienne ; une course échue peut rester visible dans la liste du chauffeur jusqu'à l'un de ces déclencheurs (pas de modification de l'appli Chauffeur). Tâche toutes les 5 min au passage à Vercel Pro.

## D-040 — Lot M4f (après la course, sans facturation) : choix provisoires (2026-12-16)
**Date** : 2026-12-16 · **Statut** : provisoire (choix du chef, au plus près d'Uber), à valider par Fayssal

- **Note** : 1 à 5 étoiles + commentaire facultatif (≤ 500 caractères, nettoyé), une seule par course, possibilité de passer ; invitation à l'avis Google **seulement après 5 étoiles**, lien fourni par `GOOGLE_REVIEW_URL` (hôtes Google uniquement). Moyenne du chauffeur publiée à partir de 10 notes puis toutes les 5, sur une fenêtre de 20 notes au minimum (précise D-036).
- **Reçu** (pas de facture, D-032) : course terminée et encaissée, ou frais d'annulation encaissés ; date, trajet, montant TTC, carte (marque + 4 chiffres), numéro de course, prénom du chauffeur, mentions « Izymoto · 25 Rue de Ponthieu, 75008 Paris · contact@izymoto.com » et « Ce reçu n'est pas une facture ». Raison sociale, SIRET et mention de TVA à compléter (comptable). Un remboursement partiel n'est pas déduit.
- **Recommander** : relance un devis avec le départ et l'arrivée d'une course passée (terminée ou annulée) du même compte ; prix recalculé.
- **Lieux** : Domicile et Travail uniques ; renommer seulement les lieux « Autre ».

---

## Qui voit quoi (référence d'isolation)

| Donnée | Client particulier | Collaborateur | Admin entreprise | Chauffeur | Admin Izymoto |
| --- | --- | --- | --- | --- | --- |
| Ses propres courses | Oui | Oui | Oui | — | Oui |
| Courses pro des collègues | — | Non | Oui, sa société uniquement | — | Oui |
| Courses perso d'un salarié | — | — | Non | — | Oui |
| Courses à prendre | Non | Non | Non | Version sans données perso, si compte validé | Oui |
| Coordonnées du passager | — | — | — | Course assignée uniquement, pendant sa durée | Oui |
| Factures et soldes entreprise | Non | Son budget | Oui | Non | Oui |
| IBAN et documents chauffeur | Non | Non | Non | Les siens | Oui, journalisé |

Tout ce qui ne figure pas dans ce tableau est refusé par défaut.
