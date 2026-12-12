# Lot M3d — « En route » et « Arrivé au point de départ »

Date : 2026-12-12 · Statut : **plan technique, porte 1 fonctionnelle donnée (D-023)** · Classement : **SENSIBLE** (transitions de course, fenêtre de partage de position)
Base : `lot/M3b-position` · Branche : `lot/M3d-en-route`
Agents : `dev-fullstack` (serveur, site, admin), `mobile-expo` (appli, après M3b-4), puis `securite-reviewer` et `qa-tests`.
Références : D-014, D-016, D-017 (« `on_the_way` attend M3b »), D-020 à D-023 ; feuille de route § M3d ; plan M3b.

## 0. Arbitrages (mode autonome, 2026-12-12)
- Décidé par le chef : pas de nouveau statut (dates horodatées) ; `start` reste possible sans « Arrivé » ; `EN_ROUTE_MAX_LEAD_MINUTES = 180` ; pas d'e-mail ni de SMS ; pas de contrôle de proximité.
- **En attente de Fayssal** (défaut protecteur) : « en route » ouvre-t-il le partage de position avant les 60 min ? **`EN_ROUTE_OPENS_TRACKING = false`** par défaut, les deux branches testées.

## 1. Modèle : champs horodatés, statut inchangé
Deux champs écrits uniquement par le serveur sur `bookings/{id}` : `driverEnRouteAt`, `driverArrivedAt` (Timestamp), sur le modèle de `driverAcceptedAt` / `driverStartedAt` (`lib/rides/actions.ts`). Le statut reste `assigned` jusqu'à « Démarrer ».
Pourquoi pas de nouveaux statuts : `status` est lu à plus de 25 endroits (règles `bookings` et `rideLocations`, `TRACKED_STATUSES`, pool, `driverRides`, webhook Stripe, `deferredHold`, suppression de compte, abonnements `in [assigned, in_progress]` web et mobile, tâches quotidiennes, libellés). Avec des dates, aucun lecteur ne change : zéro risque sur le paiement.
Étape affichée (fonction pure) : `in_progress` → « En course » ; sinon `driverArrivedAt` → « Chauffeur arrivé » ; sinon `driverEnRouteAt` → « Chauffeur en route » ; sinon « Acceptée ».

## 2. Serveur (`lib/rides/actions.ts`, route générique existante)
- `RideAction` += `en_route`, `arrived` ; `ACTIONS` de `app/api/rides/[action]/route.ts` idem → `POST /api/rides/en_route` et `/api/rides/arrived` `{ bookingId }`.
- Conditions dans la transaction existante : fiche `active`, `ride.driverId === uid` (403 `NOT_YOUR_RIDE`), `status === "assigned"` (409 `BAD_STATE`).
  - `en_route` : `driverArrivedAt` déjà posé → 409 `BAD_STATE` ; départ à plus de `EN_ROUTE_MAX_LEAD_MINUTES` (180, `lib/rides/location.ts`, départ lu avec la même logique que `trackingOpensAtFor`) → 409 `TOO_EARLY`.
  - `arrived` : n'exige pas « en route ».
  - Idempotence : champ déjà posé → 200 sans écriture, sans audit, sans notification.
- `start` reste autorisé depuis `assigned` sans « Arrivé » (site chauffeur, anciennes compilations).
- `release` remet `driverEnRouteAt` et `driverArrivedAt` à `null`.
- Audit : `ride.en_route`, `ride.arrived` (`details.trackingOpenedEarly: true` si fenêtre avancée).
- Effets : `notifyRideStatus("ride_en_route" | "ride_arrived", …)`.
- `EN_ROUTE_OPENS_TRACKING` (`lib/rides/location.ts`, défaut `false`) : si `true`, la transaction `en_route` écrit `trackingOpensAt = min(trackingOpensAt, now)` ; la règle `leadOk()` l'applique sans modification.
- Règles Firestore : **inchangées**. Webhook Stripe et tunnel de paiement : **inchangés**.
- `lib/account/deleteAccount.ts` : ajouter les deux dates à `BOOKING_KEPT_FIELDS` (dates, conforme D-016).
- `scripts/seed-staging.mjs` : une course `assigned` avec `driverEnRouteAt`.

## 3. Notifications et affichage
- Push Expo client (appli client en M4) : `ClientEventType` += `ride_en_route` (« Chauffeur en route » / « Votre chauffeur est en route vers le point de départ. »), `ride_arrived` (« Chauffeur arrivé » / « Votre chauffeur vous attend au point de départ. »). Textes fixes, sans donnée personnelle ; invités : rien. Pas d'e-mail ni de SMS.
- `lib/rides/steps.ts` (pur) : `rideStep(b)`, `rideStepLabel(b)`.
- Page de suivi `app/profil/courses/[id]/page.tsx` : phrase d'en-tête selon l'étape ; heure d'arrivée masquée une fois arrivé. **Correction d'un défaut M3b** : avant `trackingOpensAt`, la lecture de la position est refusée et prise pour une fin (« Suivi terminé ») → ne s'abonner qu'à partir de `trackingOpensAt` (minuterie), afficher « Le suivi démarrera vers HH:MM », se réabonner si `trackingOpensAt` change.
- Profil `app/profil/page.tsx` : sous-libellé sous le badge.
- Admin : sous-libellé (`ReservationsTable.jsx`, `app/admin/page.jsx`) ; chronologie avec heures (`ReservationDetailsModal.jsx`).
- Site chauffeur : `lib/firebase/dispatch.ts` (`enRouteRide`, `arrivedRide`, dates exposées) ; `app/chauffeur/mes-courses/page.tsx` : boutons En route → Arrivé → Démarrer, Libérer toujours visible.

## 4. Appli Chauffeur (`mobile-expo`, après M3b-4)
- `mobile/packages/shared/src/rides.ts` : `ActiveRide` / `hydrateActiveRide` += `enRouteAt`, `arrivedAt` ; `RideAction` / `RIDE_ACTION_PATH` += `en_route`, `arrived` ; `rideStep` ; `availableOptions` : acceptée → navigate, en_route, release ; en route → navigate, arrived, release ; arrivé → navigate, start, release ; `rideStepLabel` ; `TOO_EARLY` (« Trop tôt : la course part dans plus de 3 h. »).
- Écran course : confirmations « Partir vers le client ? » / « Le client sera prévenu que vous êtes en route. » et « Signaler votre arrivée ? » / « Le client sera prévenu que vous l'attendez. ».
- `RideCards.tsx` : pastille par `rideStepLabel`.
- Si `EN_ROUTE_OPENS_TRACKING` passe à `true` : le contrôleur de position M3b-4 doit redémarrer quand `trackingOpensAt` avance.

## 5. Tests
- `tests/api/rides.test.ts` : acceptations, refus (autre chauffeur, suspendu, `in_progress` / `awaiting_driver` / `cancelled`, `en_route` après `arrived`, `TOO_EARLY`, sans jeton), idempotence (un audit, une notification), `arrived` sans `en_route`, `start` sans `arrived`, `release` remet les dates, les deux valeurs d'`EN_ROUTE_OPENS_TRACKING`, corps injecté ignoré.
- `tests/api/push.test.ts` : textes et types, client seulement, invité exclu.
- `tests/api/mobile-contract-m3.test.ts` ; `tests/api/account-delete.test.ts` (dates conservées) ; `rideStep` ; `tests/rules/isolation.test.ts` (client et chauffeur ne peuvent écrire ni les dates ni `trackingOpensAt`).
- Mobile : `rideStep`, `availableOptions` (toutes combinaisons), `hydrateActiveRide`, `TOO_EARLY`.

## 6. Découpage
1. M3d-1 serveur (SENSIBLE, `dev-fullstack`). 2. M3d-2 site et admin (dont correctif de la page de suivi). 3. M3d-3 appli (`mobile-expo`, après M3b-4). 4. QA, ligne sous D-023, rapport, journal.

## 7. Critères d'acceptation (émulateur + Android staging)
1. Suites `tests/` et `mobile/` vertes ; types OK ; `git diff` vide sur le webhook Stripe, les routes de paiement et `firestore.rules`.
2. Android : Accepter → En route → Arrivé → Démarrer → Terminer, chacun confirmé ; étape conservée après redémarrage.
3. Double appui / réessai : un seul audit, une seule notification.
4. Site client : phrase mise à jour en < 2 s ; avant la fenêtre « Le suivi démarrera vers HH:MM », jamais « Suivi terminé ».
5. Admin : sous-libellé et chronologie. Site chauffeur : mêmes boutons.
6. Libérer après « Arrivé » : retour au pool, dates à `null`, position effacée.
7. Course dans plus de 3 h : « En route » refusé avec message clair.
8. Compte de test de production jamais mis en ligne (D-023).

## 8. Hors périmètre / décisions de Fayssal
« En route » ouvre le partage avant 60 min (défaut non) ; e-mail ou SMS « chauffeur arrivé » ; « Arrivé » obligatoire avant « Démarrer » ; temps et frais d'attente ; contrôle de proximité ; toute modification du webhook ou du tunnel de paiement.
