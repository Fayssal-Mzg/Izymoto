# Lot M3b — Position du chauffeur pendant la course et suivi client

Date : 2026-12-12 · Statut : **plan technique, porte 1 fonctionnelle donnée (D-023)** · Classement : **SENSIBLE** (données de localisation, règles Firestore, serveur)
Base : `integration/M3-base` + lot M3 · Branche : `lot/M3b-position`
Agents : `dev-fullstack` (règles, serveur, site), `mobile-expo` (appli), puis `securite-reviewer` et `qa-tests`.
Références : D-006, D-014, D-015, D-017, D-020, D-021, D-023 ; feuille de route § M3b.

## 0. Arbitrages (mode autonome, 2026-12-12)
- **Décidés par le chef** (cohérents avec D-021 / D-023, notés au journal) :
  - Hors service pendant une course : **le partage continue** (il est lié à la course ; D-021 autorise hors service pendant une course).
  - Recalcul de l'itinéraire au démarrage (changement de destination départ → arrivée) : **oui**, conséquence technique.
  - Écriture directe de `rideLocations/{bookingId}` par l'appli : conséquence directe de D-023 (« seul le chauffeur assigné écrit », 4 s) ; écart à D-020 limité à ce seul document, à consigner dans DECISIONS.md avec le lot.
- **En attente de Fayssal** (valeurs par défaut les plus protectrices, modifiables par une constante) :
  - Course réservée à l'avance : partage seulement à partir de **60 min avant le départ** (`TRACKING_LEAD_MINUTES`), pour ne jamais exposer des heures de position ni le domicile du chauffeur.
  - iOS : si l'étape 0 montre qu'expo-location exige l'autorisation « Toujours », **arrêt** ; d'ici là, Android d'abord (Apple pas encore disponible).
- **Actions de Fayssal** : activer l'API Routes, créer `GOOGLE_ROUTES_API_KEY` (staging puis production, Vercel), budget Google Cloud. Sans clé, le suivi fonctionne sans tracé d'itinéraire (heure d'arrivée à vol d'oiseau, signalée comme approximative).

## 1. Écart assumé à « écritures par route » (D-020)
Une route à 4 s représente ~900 appels/h par chauffeur vers Vercel (latence, coût, authentification à chaque appel) pour une donnée sans valeur d'argent ni effet sur le statut. Écriture directe limitée à **un seul document** par course, règles strictes (liste blanche, bornes, horodatage serveur, cadence minimale, course et chauffeur revérifiés par `get()`). Toutes les autres écritures restent serveur (effacement, itinéraire, transitions).

## 2. Modèle de données
`rideLocations/{bookingId}`, un document par course, écrasé, sans historique :

| Champ | Type | Contrainte |
|---|---|---|
| `driverId` | string | `== request.auth.uid` |
| `lat`, `lng` | number | arrondis à 5 décimales ; bornes -90..90 / -180..180 |
| `heading` | number \| null | 0 ≤ h < 360 ; `null` si invalide (iOS : -1) |
| `speed` | number \| null | 0..70 m/s |
| `accuracy` | number \| null | 0..5000 m |
| `ts` | timestamp | `serverTimestamp()`, imposé `== request.time` |

Itinéraire en cache sur la course : `bookings/{id}.trackingRoute` = `{ phase: "pickup"|"dropoff", polyline, distanceMeters, durationSeconds, computedAt, count }`, absent de `BOOKING_KEPT_FIELDS` (`lib/account/deleteAccount.ts`) donc supprimé à la pseudonymisation.

**Effacement serveur**, dans la même transaction que le changement de statut — nouveau `lib/rides/location.ts` :
- `syncRideTrackingInTx(tx, bookingId, before, after)` : si `after` absent, statut hors `assigned`/`in_progress` ou chauffeur changé → `tx.delete(rideLocations/{id})` et `trackingRoute: FieldValue.delete()`.
- Appels : `lib/rides/actions.ts` à côté de `syncDriverHistoryInTx` (terminer, libérer, statut admin dont annulation, suppression admin) ; `lib/rides/pool.ts` (`refreshRidePool`).
- Webhook Stripe : **non modifié** (tunnel de paiement, accord de Fayssal requis — CLAUDE.md §10). Les transitions décidées par le webhook (`completed`, `cancelled`) sont couvertes par la purge quotidienne ; entre-temps le document est illisible (la règle de lecture exige une course suivie) et la tâche de l'appli s'arrête sur le changement de statut.
- Filet quotidien : `purgeStaleRideLocations()` avec `reconcileRidePool` (tâche `deferred-holds`) : efface tout document dont la course n'est plus suivie ou dont `ts` > 1 h.
- Suppression de compte : effacer les `rideLocations` où `driverId == uid`.
- Le chauffeur n'efface PAS son document (`delete` réservé à l'admin : sinon delete + create contournerait la cadence) ; le serveur est seul garant de l'effacement.
- Lecture client limitée au chauffeur actuellement assigné (`resource.data.driverId == booking.driverId`). Fenêtre `TRACKING_LEAD_MINUTES = 60` (`lib/rides/location.ts`) imposée par le serveur ET les règles via `bookings.trackingOpensAt` (Timestamp = départ − 60 min), écrit par le SERVEUR dans la transaction d'acceptation (`lib/rides/actions.ts`), quel que soit le format de `reservationDate` (Timestamp ou chaîne ISO ; date absente ou illisible : ouvert tout de suite, journalisé dans l'audit). Aucune route de paiement n'écrit ce champ. Règle `leadOk()` : `in_progress` → ouvert ; sinon `request.time >= trackingOpensAt` ; si `trackingOpensAt` est absent (courses assignées avant ce lot) → ancienne logique sur `reservationDate` Timestamp, sinon ouvert. La route d'itinéraire applique la même condition (409 `TRACKING_NOT_OPEN`). `trackingOpensAt` est effacé avec les autres champs de suivi (course plus suivie, changement de chauffeur) et n'est pas conservé à la pseudonymisation. Si l'admin change la date d'une course déjà assignée hors de l'acceptation, la valeur reste celle de l'acceptation (acceptable).
- Changement de chauffeur : `trackingRoute` effacé, `trackingRouteLock` (plafond de calculs) conservé pour toute la course ; effacé seulement quand la course est terminée, annulée ou supprimée.
- La route d'itinéraire refuse une position de plus de 2 min (NO_POSITION).

## 3. Règles Firestore (avant le bloc par défaut)
```
match /rideLocations/{bookingId} {
  function bk() { return get(/databases/$(database)/documents/bookings/$(bookingId)).data; }
  function tracked() { return exists(/databases/$(database)/documents/bookings/$(bookingId))
                         && bk().get('status', '') in ['assigned', 'in_progress']; }
  function optNum(k, lo, hi) { return request.resource.data.get(k, null) == null
     || (request.resource.data[k] is number && request.resource.data[k] >= lo && request.resource.data[k] <= hi); }
  allow read: if (isSignedIn() && tracked() && bk().get('userId', '') == request.auth.uid) || isAdmin();
  allow create, update: if isSignedIn()
    && request.resource.data.keys().hasOnly(['driverId','lat','lng','heading','speed','accuracy','ts'])
    && request.resource.data.keys().hasAll(['driverId','lat','lng','ts'])
    && request.resource.data.driverId == request.auth.uid
    && request.resource.data.lat is number && request.resource.data.lat >= -90 && request.resource.data.lat <= 90
    && request.resource.data.lng is number && request.resource.data.lng >= -180 && request.resource.data.lng <= 180
    && optNum('heading', 0, 359.99) && optNum('speed', 0, 70) && optNum('accuracy', 0, 5000)
    && request.resource.data.ts == request.time
    && (resource == null || request.time > resource.data.ts + duration.value(2, 's'))
    && tracked() && bk().get('driverId', '') == request.auth.uid
    && isValidatedDriver();
  allow delete: if (isSignedIn() && resource.data.driverId == request.auth.uid) || isAdmin();
}
```
- Le chauffeur ne relit pas sa propre position. Requête de liste refusée de fait. Cadence ≥ 2 s imposée (appli : 4 s).
- Tests `tests/rules/ride-location.test.ts` : acceptations (chauffeur assigné sur `assigned` / `in_progress`) ; refus (autre chauffeur, `pending`, suspendu, client, anonyme ; course `awaiting_driver`, `completed_by_driver`, `cancelled`, inexistante ; `driverId` usurpé, champ en trop, types et bornes ; `ts` client ; cadence < 2 s, acceptée à 5 s) ; lecture (client de la course oui pendant le suivi, non après ; autre client non ; chauffeur non ; admin oui ; liste non) ; suppression (chauffeur et admin oui, client non).

## 4. Appli Chauffeur (`mobile-expo`)
**Étape 0 (faite le 2026-12-12, `expo-location` 58.0.24 et `expo-task-manager` 58.0.15 lus dans `node_modules`)** :
- (a) Android : **confirmé**. `LocationModule.kt` (`startLocationUpdatesAsync`) ne vérifie `ACCESS_BACKGROUND_LOCATION` que si `foregroundService` est absent ; avec `foregroundService`, il exige seulement la permission de premier plan (fine/coarse), `FOREGROUND_SERVICE` et (Android 14+) `FOREGROUND_SERVICE_LOCATION`, **et que l'appli soit au premier plan au démarrage** (`ForegroundServiceStartNotAllowedException` sinon). Le manifeste de la bibliothèque ne déclare pas `ACCESS_BACKGROUND_LOCATION` (le plugin ne l'ajoute que si `isAndroidBackgroundLocationEnabled`).
- (b) iOS : **confirmé**. `LocationModule.swift` ne vérifie que la permission de premier plan (« Lorsque l'app est active ») et la présence de `UIBackgroundModes: location` ; `EXLocationTaskConsumer.m` active `allowsBackgroundLocationUpdates` et `showsBackgroundLocationIndicator` (option). Aucune exigence « Toujours » : pas d'arrêt. Limite connue d'iOS : sans « Toujours », iOS ne relance pas l'appli tuée ; le partage reprend à la prochaine ouverture.
- Conséquence de (a) : le service ne peut démarrer qu'**appli ouverte**. Une course réservée à l'avance dont la fenêtre s'ouvre pendant que l'appli est en arrière-plan démarre au retour au premier plan (état « Ouvrez l'application… »).

**Configuration** (`app.config.ts`) : plugins `expo-location` (`locationWhenInUsePermission`, `isIosBackgroundLocationEnabled: true`, `isAndroidBackgroundLocationEnabled: false`, `isAndroidForegroundServiceEnabled: true` ; `locationAlwaysAndWhenInUsePermission`, `locationAlwaysPermission`, `motionUsagePermission` et `locationFullAccuracyPermission` à `false` pour ne déclarer aucun texte inutile) et `expo-task-manager` ; `android.blockedPermissions` += `ACCESS_BACKGROUND_LOCATION` ; manifeste de confidentialité iOS : `NSPrivacyCollectedDataTypePreciseLocation` (lié, sans pistage, `AppFunctionality`). Nouvelle compilation native requise.

**Textes** :
- iOS `NSLocationWhenInUseUsageDescription` : « Pendant une course que vous avez acceptée, Izymoto transmet votre position au client de cette course pour qu'il suive votre arrivée. Le partage s'arrête automatiquement à la fin de la course. »
- Notification Android : « Course en cours : position partagée » / « Le client de la course suit votre position. Arrêt automatique à la fin de la course. »
- Écran d'information (`app/permission-position.tsx`) : « Partager votre position pendant les courses » — « Quand vous acceptez une course, votre position est envoyée toutes les quelques secondes au client de cette course uniquement, jusqu'à la fin de la course. Seule la dernière position est conservée ; elle est effacée à la fin. Rien n'est envoyé hors course. Vous pouvez refuser : la course reste possible, mais le client ne verra pas votre arrivée. » — boutons « Continuer » / « Plus tard ».

**Code** :
- `mobile/packages/shared/src/location.ts` (pur, testé) : `toLocationDoc(fix, uid)` (arrondi, cap/vitesse invalides → `null`, relevé > 10 s ou précision > 200 m rejeté) ; `shouldSend(last, fix, now)` (≥ 4 s et ≥ 10 m ou cap > 20°, signe de vie toutes les 30 s à l'arrêt) ; `trackingWindowOpen(booking, now)` (`TRACKING_LEAD_MINUTES` = 60).
- `src/location/task.ts` : `TaskManager.defineTask("izymoto-ride-location")` au niveau module, importée en tête de `app/_layout.tsx` ; une seule écriture en vol.
- Options : `accuracy: High`, `timeInterval: 4000`, `distanceInterval: 10`, `activityType: OtherNavigation`, `pausesUpdatesAutomatically: false`, `showsBackgroundLocationIndicator: true`, `foregroundService` (textes ci-dessus, `killServiceOnDestroy: true`).
- `src/location/controller.ts` (logique sans module natif, testée) + `provider.tsx` : le démarrage suit l'écoute temps réel des courses assignées / en cours du chauffeur, donc il a lieu juste après le succès d'`accept` (si fenêtre ouverte) ; reprise au lancement / premier plan (requête `bookings` driverId + statut suivi) ; arrêt sur `complete` / `release`, changement de statut ou `permission-denied` de la course, fiche non `active`, déconnexion ou suppression de compte (avant `signOut`).
- Permission refusée : course entièrement possible, bandeau « Position non partagée : le client ne voit pas votre arrivée » + « Activer ».

## 5. Site client (`dev-fullstack`)
- Page `app/profil/courses/[id]/page.tsx` « Suivre ma course », lien depuis `app/profil/page.tsx` si statut `assigned` / `in_progress`.
- `onSnapshot(bookings/{id})` puis `onSnapshot(rideLocations/{id})` tant que suivi ; `permission-denied` = fin.
- Carte `@react-google-maps/api` déjà chargée (`GoogleMapsProvider`), sans nouvelle librairie.
- `lib/rides/tracking.ts` (pur, testé) : `decodePolyline`, `haversine`, `distanceToPolyline`, `remainingAlong`, `lerpAngle`.
- Interpolation `requestAnimationFrame` de la position affichée vers la nouvelle, durée `clamp(ts1 − ts0, 1 000, 6 000) ms` ; saut direct si écart > 15 s ou > 500 m. Cap : `heading` si `speed > 1 m/s`, sinon azimut entre relevés > 5 m, sinon dernier cap ; rotation interpolée. Position > 30 s : marqueur grisé.
- Itinéraire : `POST /api/rides/tracking-route` `{ bookingId, reroute? }` — `requireAuth`, appelant = `booking.userId` ou admin, course suivie, position existante ; Routes API `computeRoutes` (`TWO_WHEELER`, repli `DRIVE`), clé serveur `GOOGLE_ROUTES_API_KEY` ; cache `trackingRoute` par phase ; ≤ 1 recalcul/min, ≤ 20 par course, journalisé ; sans clé → 503 propre, la page affiche une estimation à vol d'oiseau.
- Déviation : > 150 m de la polyligne sur 2 relevés de précision ≤ 50 m → `reroute: true`.
- Heure d'arrivée locale : distance restante le long de la polyligne / vitesse (itinéraire, puis mélange 50/50 avec moyenne lissée α = 0,2 des vitesses > 1 m/s dès 5 relevés), arrondie à la minute.

## 6. Découpage
1. M3b-1 serveur + règles (`dev-fullstack`) ; 2. M3b-2 route d'itinéraire ; 3. M3b-3 page de suivi ; 4. M3b-4 appli (`mobile-expo`, après fusion du lot M3 dans la branche). Relecture `securite-reviewer` sur 1, 2, 4 ; `qa-tests` sur l'ensemble.

## 7. Critères d'acceptation (émulateur + Android sur staging)
1. Tests des règles verts (cadence, champs, statut) ; suites `tests/` et `mobile/` vertes ; types OK.
2. Manifeste Android fusionné sans `ACCESS_BACKGROUND_LOCATION`.
3. Android : acceptation → notification permanente → mise à jour ~4 s en roulant ; écran verrouillé 10 min : continue.
4. Arrêt 2 min : ≤ 1 écriture / 30 s.
5. Appli tuée puis rouverte pendant la course : reprise automatique.
6. Terminer, libérer, annulation admin : `rideLocations/{id}` et `trackingRoute` effacés dans la transaction ; transitions du webhook : document illisible immédiatement, effacé par la purge quotidienne ; tâche arrêtée.
7. Suspension pendant la course : écritures refusées, tâche arrêtée.
8. Permission refusée : course possible, bandeau, aucun plantage.
9. Site : seul le client de la course voit la page ; marqueur fluide orienté ; ≤ 1 calcul par phase sans déviation ; recalcul après détour > 150 m ; heure d'arrivée ± 3 min.
10. Course à l'avance : aucun partage avant 60 min du départ.
11. Compte de test de production jamais mis en ligne (D-023).

## 8. Points juridiques et stores (à traiter par Fayssal)
Play : déclaration « service de premier plan : position » (vidéo), formulaire « Sécurité des données ». Apple : textes Info.plist, manifeste de confidentialité, justification `UIBackgroundModes: location`. RGPD : politique de confidentialité (finalité suivi de course, conservation jusqu'à la fin + 24 h max en cas d'échec d'effacement), information des chauffeurs (CGU chauffeurs). Hors lot : position côté admin (sans écran), lien de partage, suivi d'une course invitée.
