# API Client v1 — contrat des routes `/api/client/*`

Lot M4a (D-032). Contrat unique entre le serveur Next.js et l'appli Client (Expo). **Staging uniquement** pour l'instant. Tenu à jour par le lot serveur ; toute évolution incompatible passe par une nouvelle version (`/api/client/v2/...`).

Base : `EXPO_PUBLIC_API_BASE_URL` (prévisualisation Vercel de `lot/M4-client`). Format : JSON UTF-8, montants en **centimes entiers** (`...Cents`), dates en ISO 8601 UTC (`2026-12-20T13:30:00.000Z`), textes utilisateur en français.

## 1. Règles communes

### Authentification
- En-tête obligatoire : `Authorization: Bearer <jeton d'identité Firebase>` (jeton vérifié côté serveur, révocation contrôlée).
- **Aucun identifiant de compte** (uid, userId, companyId, driverId) n'est lu dans le corps, les paramètres ou les en-têtes : le compte est celui du jeton.
- Compte exclu (D-003, D-030) : administrateur (`isAdmin` vrai) ou fiche chauffeur `drivers/{uid}` dont le statut n'est ni `rejected` ni `deleted` (active, en attente, suspendue) → **403 `not_client`**. Un candidat refusé ou supprimé peut être client.

### Erreurs
Toujours `{ "error": "<message en français affichable>", "code": "<code machine>" }`, plus des champs propres à l'erreur. Codes HTTP :

| HTTP | `code` | Sens |
| --- | --- | --- |
| 400 | `invalid_request` (et codes précis ci-dessous) | corps ou paramètre invalide |
| 401 | `unauthenticated` | jeton absent, invalide, expiré ou révoqué (se reconnecter) |
| 403 | `not_client` | compte exclu (voir ci-dessus) |
| 404 | `not_found` (ou code précis) | ressource inexistante **ou qui n'est pas celle du compte** (jamais de différence entre les deux) |
| 409 | codes précis | état incompatible (créneau, prix, paiement, annulation…) |
| 429 | `rate_limited` | trop de requêtes ; en-tête `Retry-After` (secondes) |
| 502 | `maps_failed`, `routes_failed`, `payment_provider_failed` | service tiers en échec |
| 503 | `maps_unavailable`, `routes_unavailable`, `auth_unavailable` | service ou clé indisponible |
| 500 | `server_error` | erreur interne (aucun détail) |

### Limites de débit (par compte, fenêtre FIXE d'une minute, compteur Firestore partagé entre instances)
Le plafond est rendu à chaque nouvelle minute : à cheval sur deux minutes, jusqu'à 2 × le plafond peut passer. Au-delà : 429 `rate_limited` avec `Retry-After` (secondes).
`places/autocomplete` 60 · `places/details` 30 · `quote` 20 · `orders` 10 · `orders/{id}/finalize` 20 · `rides/{id}/cancel` 10 · `rides/{id}/share` 10 · `rides/{id}/rating` 10 · `rides/{id}/receipt` 20 · `saved-places` (écritures) 30 · lectures (`config`, `rides`) 120.

### Temps réel ou API : ce qui est lu où
- **Statut de la course et position de la moto en direct : Firestore (règles existantes, aucune modification)**. L'appli ouvre `onSnapshot(bookings/{bookingId})` (le client lit ses propres courses) et `onSnapshot(rideLocations/{bookingId})` (lisible uniquement par le client de la course, pendant `assigned` / `in_progress`, dans la fenêtre de partage ; document unique écrasé toutes les 3 à 5 s). Raison : latence minimale, pas de coût de route, règles déjà testées (M3b).
- **Tout le reste passe par l'API** : fiche chauffeur publique, téléphone, heure d'arrivée, montants et statut de paiement lisibles, frais d'annulation, liste des courses. Raison : `drivers/` n'est jamais lisible par un client, le téléphone ne doit sortir que pendant la course, et les montants sont mis en forme par le serveur. `GET /api/client/rides/{id}` renvoie aussi la dernière position et l'heure d'arrivée estimée (repli par sondage toutes les 5 s si l'abonnement Firestore est coupé).

## 2. Configuration

### `GET /api/client/config`
Auth Bearer. Valeurs de `settings/pricing` (défauts dans le code si le document est absent). Les montants viennent d'ici, jamais codés en dur dans l'appli.

200 :
```json
{
  "priority": { "enabled": true, "amountCents": 2000 },
  "longDistanceKm": 80,
  "quoteTtlSeconds": 600,
  "cancellation": {
    "immediateFreeMinutes": 5, "immediateFeeCents": 1000,
    "scheduledFreeHoursBefore": 1, "scheduledFeePercent": 50,
    "noShowWaitMinutes": 10, "noShowFeePercent": 50, "noShowMinFeeCents": 1000
  },
  "ratings": { "windowSize": 50 },
  "savedPlacesMax": 20,
  "googleReviewUrl": "https://g.page/r/…/review",
  "shortcuts": [ { "id": "cdg", "kind": "airport", "name": "Charles de Gaulle (CDG)", "address": "Aéroport Paris-Charles de Gaulle, 95700 Roissy-en-France", "lat": 49.0097, "lng": 2.5479 } ]
}
```
`googleReviewUrl` : valeur de la variable serveur `GOOGLE_REVIEW_URL` ; `null` si elle est absente ou invalide (https seulement, sans identifiants ni fragment, 300 caractères au plus) : l'appli n'invite alors pas à laisser un avis.
`shortcuts` : liste canonique des aéroports (CDG, Orly, Beauvais, Le Bourget) et gares (Nord, Lyon, Montparnasse, Est, Saint-Lazare, Austerlitz) des forfaits ; adresses et coordonnées acceptées telles quelles par le devis (zone reconnue, cohérence adresse / coordonnées vérifiée par les tests). L'appli les utilise au lieu de constantes propres.
(La part chauffeur des frais, 80 %, n'est pas exposée.)

### `GET /api/admin/settings/pricing` et `PUT /api/admin/settings/pricing`
Auth admin (`requireAdmin`). `PUT` : corps = objet complet ou partiel (mêmes clés que ci-dessus, plus `driverFeeShareRate` entre 0 et 1, et `maps.dailyCap` : plafond journalier global d'appels Google, entier 0 à 1 000 000, et `maps.perUserDailyCap` : plafond journalier par compte, entier 0 à 100 000, 300 par défaut) ; valeurs bornées côté serveur (400 `invalid_settings`) ; chaque modification est journalisée (`auditLogs`, `settings.pricing`, avec `before` et `after` des groupes modifiés). Prise en compte sous 60 s.

## 3. Recherche d'adresses (clé Google jamais dans l'appli)

Clé lue côté serveur : `GOOGLE_MAPS_SERVER_API_KEY`, à défaut `GOOGLE_ROUTES_API_KEY`. Absente → **503 `maps_unavailable`**. Plafond **global** journalier d'appels Google (`settings/pricing` → `maps.dailyCap`, 3 000 par défaut, tous comptes confondus, compteur Firestore) : atteint → **503 `maps_unavailable`** jusqu'au lendemain (heure de Paris). Plafond **par compte** (`maps.perUserDailyCap`, 300 par défaut) : atteint → **429 `daily_limit`** jusqu'au lendemain. Le compteur global est un document unique (pas de répartition en plusieurs documents) ; une réponse servie par le cache n'en consomme pas. Biais Île-de-France (cercle de 50 km autour de Paris, `includedRegionCodes: ["fr"]`). `sessionToken` : chaîne aléatoire de l'appli (8 à 64 caractères `A-Za-z0-9_-`), la même pour toute une saisie (autocomplétion puis détails).

### `POST /api/client/places/autocomplete`
```json
{ "input": "12 rue de riv", "sessionToken": "k3j2h...", "near": { "lat": 48.85, "lng": 2.35 } }
```
`input` 2 à 200 caractères ; `near` facultatif (position du client, remplace le centre du biais). 200 :
```json
{ "suggestions": [ { "placeId": "ChIJ...", "primaryText": "12 Rue de Rivoli", "secondaryText": "75004 Paris, France", "description": "12 Rue de Rivoli, 75004 Paris, France" } ] }
```
(5 suggestions au plus.) Erreurs : 400 `invalid_request`, 429, 502 `maps_failed`, 503 `maps_unavailable`.

### `POST /api/client/places/details`
```json
{ "placeId": "ChIJ...", "sessionToken": "k3j2h..." }
```
200 :
```json
{ "place": { "placeId": "ChIJ...", "name": "12 Rue de Rivoli", "address": "12 Rue de Rivoli, 75004 Paris", "lat": 48.8556, "lng": 2.3606, "postalCode": "75004" } }
```
`address` est l'adresse normalisée à envoyer telle quelle au devis (un seul code postal à 5 chiffres, sans « , France »). Erreurs : 404 `place_not_found`, 400, 429, 502, 503.

### `GET /api/client/places/reverse?lat=48.8556&lng=2.3606` — géocodage inverse
Préremplit le départ depuis la position du téléphone, au format exact accepté par le devis (le géocodeur du téléphone n'est pas utilisé : il provoquait des `address_mismatch`). Même clé serveur (Geocoding API doit être activée sur la clé), même limite de débit que `details`, Île-de-France seulement. 200 :
```json
{ "place": { "address": "10 Rue de Rivoli, 75001 Paris", "lat": 48.8556, "lng": 2.3606, "postalCode": "75001", "city": "Paris", "reverseId": "5b1f…-uuid" } }
```
`reverseId` : identifiant mémorisé par le serveur (lié au compte, valable 1 h) ; c'est lui, et non l'adresse ou les coordonnées, que l'appli envoie au devis pour ce point.
Erreurs : 400 `invalid_request` (position invalide), 404 `out_of_area` (hors Île-de-France), 404 `place_not_found` (aucune adresse avec rue et code postal), 429, 502 `maps_failed`, 503 `maps_unavailable`.

### Budget Google Maps (D-034)
Toutes les réponses Google réussies sont mises en cache par le serveur (mémoire de l'instance) : géocodage inverse à ~25 m près (24 h), détails d'un lieu par `placeId` (24 h), itinéraire du devis par couple départ / arrivée arrondi à ~110 m (15 min). Le jeton de session (`sessionToken`) de l'autocomplétion doit être repassé tel quel aux détails ; champs Google demandés réduits au strict nécessaire (FieldMask) ; limites de débit par compte. L'appli n'a rien à faire de plus, sinon réutiliser un même jeton de session par saisie et ne pas relancer l'autocomplétion à chaque frappe (≥ 2 caractères, pause de saisie conseillée ~300 ms).

## 4. Devis

### `POST /api/client/quote`
**Changement v1.1 (D-034) : plus d'adresse ni de coordonnées libres.** Chaque point (`depart`, `arrivee`) est une **référence** ; le serveur relit lui-même l'adresse et les coordonnées :
- `{ "placeId": "ChIJ…" }` : lieu choisi dans l'autocomplétion (relu via le cache des détails, ou Places) ;
- `{ "reverseId": "uuid" }` : résultat de `GET /places/reverse` du même compte (valable 1 h) ;
- `{ "shortcutId": "cdg" }` : raccourci de `GET /config` (`shortcuts[].id`) ;
- `{ "rideId": "card_pi_…", "point": "depart" | "arrivee" }` : « Recommander » (M4f). Le serveur relit adresse et coordonnées du départ ou de l'arrivée d'une course **passée** (terminée ou annulée) du **même compte** ; course inconnue, d'un autre compte, non passée, ou sans adresse et coordonnées valides : 404 `not_found` identique. Les mêmes contrôles de zone et de cohérence adresse / coordonnées que pour tout autre point s'appliquent ensuite. Forme stricte (exactement ces deux clés, `rideId` de 1 à 200 caractères `[A-Za-z0-9_-]`), sinon 400 `invalid_address`.
Toute autre forme (adresse + coordonnées, champ manquant, identifiant mal formé) → 400 `invalid_address`. `address`, `lat` et `lng` éventuellement envoyés sont **ignorés** ; la réponse (`depart`, `arrivee`) donne l'adresse et les coordonnées retenues par le serveur, et c'est cette adresse qui est enregistrée sur la course.
```json
{
  "depart":  { "placeId": "ChIJ…" },
  "arrivee": { "shortcutId": "orly" },
  "when": { "mode": "now" },
  "service": "transfer"
}
```
- `when` : `{ "mode": "now" }` (départ immédiat : départ fixé à maintenant + 15 min, supplément priorité) ou `{ "mode": "later", "at": "2026-12-20T14:30" }` (heure murale de Paris sans fuseau, ou ISO avec `Z` / décalage). Départ à moins de 75 min : supplément priorité appliqué, comme sur le site.
- `service` facultatif : `transfer` (défaut) ou `mise_a_disposition` (toujours `requiresDevis`).
- Le prix est **toujours** calculé par le serveur (formule de `lib/pricing`, forfaits aéroports/gares/zones, hors forfait = 30 € + 3 €/km arrondi à 5 €, majorations nuit / soir / week-end / réservation tardive, supplément priorité de la configuration). Distance et durée viennent de Google Routes côté serveur. Contrôles serveur : cohérence adresse / coordonnées de la zone (sinon 400 `address_mismatch`) ; pour un hors forfait, distance routière cohérente avec la ligne droite (sinon 502 `routes_failed`, jamais un prix).

200 (prix ferme) :
```json
{
  "quoteId": "2f6c1d0e-....",
  "expiresAt": "2026-12-16T10:10:00.000Z",
  "requiresDevis": false,
  "reason": null,
  "price": {
    "totalCents": 7600, "currency": "EUR", "horsForfait": false,
    "breakdown": [
      { "code": "base", "label": "Paris → Orly (forfait)", "amountCents": 7600 },
      { "code": "night", "label": "Nuit (23h-6h)", "amountCents": 4000 },
      { "code": "priority", "label": "Priorité", "amountCents": 2000 }
    ]
  },
  "route": { "distanceMeters": 17850, "durationSeconds": 1380, "polyline": "encoded" },
  "when": { "mode": "now", "departureAt": "2026-12-16T10:15:00.000Z", "immediate": true },
  "depart": { "address": "...", "lat": 48.8556, "lng": 2.3606 },
  "arrivee": { "address": "...", "lat": 48.7262, "lng": 2.3652 },
  "deferredHold": false
}
```
- `breakdown[].code` : `base`, `late` (réservation à moins de 2 h), `night`, `evening`, `weekend`, `priority`. Somme = `totalCents`.
- `route` peut être `null` pour un forfait si Google Routes est indisponible (le prix reste ferme). Hors forfait sans Routes : 503 `routes_unavailable`.
- `deferredHold` : départ à 5 jours ou plus → l'appli reçoit un `setup` au lieu d'un `payment` à la commande (carte enregistrée, empreinte posée 3 jours avant).

200 (devis nécessaire) : `requiresDevis: true`, `reason` : `long_distance` (distance ≥ `longDistanceKm`) ou `mise_a_disposition`, `price: null`, pas de `quoteId` exploitable pour commander (`quoteId: null`). L'appli renvoie alors vers la demande de devis (route existante `/api/send-devis`).

Erreurs 400 : `invalid_request`, `invalid_address`, `address_incomplete` (pas de code postal), `address_mismatch`, `same_address`, `distance_invalid` (> 250 km), `invalid_date`, `date_in_past`, `date_too_soon` (moins de 15 min : utiliser « maintenant »), `date_too_far` (plus d'un an). 429, 502 `routes_failed`, 503 `routes_unavailable`.

## 5. Commande et paiement

### `POST /api/client/orders`
```json
{ "quoteId": "2f6c1d0e-....", "note": "Interphone 3B", "luggage": 1, "expectedTotalCents": 9600 }
```
- `note` facultative (≤ 500 caractères, vue du chauffeur pendant la course seulement), `luggage` entier 0 à 5, `expectedTotalCents` facultatif : prix affiché ; s'il diffère du prix recalculé → 409.
- Le serveur **recalcule le prix** depuis le devis stocké (jamais un montant venu de l'appli), recrée l'empreinte à l'identique du site : PaymentIntent `capture_method: "manual"`, Customer Stripe du compte (créé au besoin, identifiant gardé côté serveur), `setup_future_usage: "off_session"` (carte réutilisable). Départ ≥ 5 jours : SetupIntent (`intentType: "setup"`).
- Le profil (`users/{uid}`) doit contenir un téléphone (D-014, contact chauffeur) **vérifié par SMS** : `phoneVerified === true` et `phoneVerifiedNumber === phoneNumber`, sinon 409 `phone_not_verified` (la réservation porte le numéro vérifié). La note libre est vue du chauffeur ; elle ne figure pas dans l'e-mail de confirmation.
- Une commande dont le paiement n'est jamais confirmé (ex. PaymentSheet pas encore branché) **n'a aucun effet** : aucune réservation (créée seulement par `finalize` quand l'empreinte est autorisée), rien n'est proposé aux chauffeurs, rien n'est débité ; le PaymentIntent non confirmé expire côté Stripe. Rappeler `orders` avec le même `quoteId` renvoie les mêmes paramètres.
- **Un devis = une commande** : rappeler la route avec le même `quoteId` renvoie les mêmes paramètres tant que le paiement n'est pas autorisé.

200 :
```json
{
  "orderId": "2f6c1d0e-....",
  "intentType": "payment",
  "clientSecret": "pi_..._secret_...",
  "paymentIntentId": "pi_...",
  "customerId": "cus_...",
  "ephemeralKeySecret": "ek_test_...",
  "totalCents": 9600,
  "currency": "EUR",
  "holdScheduledFor": null
}
```
`intentType: "setup"` : `clientSecret` = secret du SetupIntent (`setupIntentId` au lieu de `paymentIntentId`), `holdScheduledFor` = date d'empreinte. Paramètres PaymentSheet : `paymentIntentClientSecret` / `setupIntentClientSecret`, `customerId`, `customerEphemeralKeySecret`, `allowsDelayedPaymentMethods: false`.

Erreurs : 404 `quote_not_found` ; 409 `phone_not_verified`, `quote_expired` (refaire un devis), `price_changed` (`newTotalCents`, `previousTotalCents` : refaire un devis et réafficher), `quote_requires_devis`, `already_authorized` (paiement déjà autorisé : appeler `finalize`), `quote_used` ; 400 `invalid_request`, `phone_required` ; 429 ; 502 `payment_provider_failed`.

### `POST /api/client/orders/{orderId}/finalize`
Corps vide. À appeler **après** la confirmation PaymentSheet (autorisation posée, 3-D Secure fait). Crée la réservation comme sur le site (`bookings/card_<pi>` ou `deferred_<seti>`, `status: awaiting_driver`, `paymentStatus: authorized` ou `card_saved`, même verrou `paymentClaims`, entrée au pool des chauffeurs, notification « nouvelle course ») **seulement si le paiement est autorisé**. Idempotente. Envoie l'e-mail de confirmation (Resend) une seule fois.

200 : `{ "bookingId": "card_pi_...", "reservationId": "CMD-ABC123", "status": "searching", "paymentStatus": "authorized" }` (rejouée plus tard, `status` reflète l'état courant de la course, ex. `cancelled`).

Filet de sécurité : si l'appli est fermée après la saisie de la carte sans appeler `finalize`, le webhook Stripe `amount_capturable_updated` de l'intention (`source: client_app`) crée la même réservation par le même chemin idempotent ; un `finalize` ultérieur renvoie cette réservation. Si une finalisation est déjà en cours (verrou récent), le webhook répond 500 pour que Stripe retente ; tout autre refus répond 200.

Erreurs : 404 `order_not_found` ; 409 `payment_not_authorized` (`stripeStatus` : l'appli peut réessayer après confirmation), `date_in_past` (empreinte libérée, `holdReleased`), `in_progress` (finalisation concurrente, réessayer), `payment_rejected`, `order_inconsistent`.

## 6. Courses du client

Statut `status` (lisible par l'appli) : `searching` (en attente d'un chauffeur), `accepted` (acceptée), `driver_en_route`, `driver_arrived`, `in_progress`, `completed`, `cancelled`. `paymentState` : `authorized` (empreinte), `card_saved` (carte enregistrée, empreinte à venir), `paid` (encaissé), `released` (empreinte libérée), `failed`, `action_required` (confirmation bancaire à refaire), `unknown`.

### `GET /api/client/rides?scope=upcoming|past&limit=20&cursor=0`
`scope` obligatoire. `limit` 1 à 50. Tri : à venir par date de départ croissante, passées par date décroissante. 200 :
```json
{ "rides": [ { "id": "card_pi_...", "reservationId": "CMD-ABC123", "status": "accepted", "depart": "…", "arrivee": "…",
  "departureAt": "2026-12-20T13:30:00.000Z", "totalCents": 9600, "paymentState": "authorized",
  "cancellationFeeCents": null, "rated": false } ], "nextCursor": "20" }
```
`nextCursor` : `null` s'il n'y a plus de page. Seules les courses du compte sont listées ; les devis ne le sont pas.

### `GET /api/client/rides/{id}`
Une course **du compte** (sinon 404 `not_found`). 200 :
```json
{
  "ride": {
    "id": "card_pi_...", "reservationId": "CMD-ABC123", "status": "driver_en_route",
    "depart": "…", "arrivee": "…", "departCoords": { "lat": 0, "lng": 0 }, "arriveeCoords": { "lat": 0, "lng": 0 },
    "departureAt": "…", "createdAt": "…", "note": "…", "luggage": 1,
    "totalCents": 9600, "capturedCents": null, "paymentState": "authorized", "cancellationFeeCents": null,
    "cancellation": null,
    "rating": null,
    "steps": { "acceptedAt": "…", "enRouteAt": "…", "arrivedAt": null, "startedAt": null, "completedAt": null }
  },
  "driver": { "firstName": "Karim", "photoUrl": null, "moto": { "brand": "Honda", "model": "Gold Wing", "color": "Noir", "plate": "AB-123-CD" }, "phone": "+33612345678" },
  "tracking": {
    "position": { "lat": 48.85, "lng": 2.35, "heading": 90, "speed": 8, "accuracy": 10, "updatedAt": "…", "stale": false },
    "eta": { "arrivalAt": "…", "remainingMeters": 3200, "approximate": false, "phase": "pickup" },
    "route": { "phase": "pickup", "polyline": "…", "distanceMeters": 4321, "durationSeconds": 612, "computedAt": 1765880000000 }
  },
  "shareActive": false
}
```
- `driver` : `null` tant qu'aucun chauffeur n'a accepté et si la course est annulée. Après la fin de course : **fiche minimale** (prénom, photo, moto, plaque), jamais de téléphone (utile à l'écran de notation). Contient **uniquement** le prénom, la photo (aujourd'hui toujours `null` : l'appli affiche les initiales), la moto (marque, modèle, couleur, plaque) et, **seulement si elle est publiée** (au moins 10 notes, D-036), `rating: { "average": 4.8, "count": 10 }` (moyenne à 0,1, nombre arrondi à la dizaine : l'appli affiche « 4,8 · 10+ ») ; le champ est absent sinon. `phone` : numéro réel (v1, D-028), **présent seulement si la course est active ET (statut `driver_en_route` / `driver_arrived` / `in_progress`, OU fenêtre de suivi ouverte)** ; avant, le champ est absent.
- `tracking` : `null` hors `accepted`…`in_progress` ou avant l'ouverture de la fenêtre de partage (départ − 60 min). `position` peut être `null` (pas encore de relevé) ; `stale: true` si plus de 30 s. `route` = itinéraire en cache sur la course ; s'il manque, l'appli peut appeler `POST /api/rides/tracking-route { bookingId }` (route existante, plafonnée) puis relire. `eta` est calculé par le serveur (position + itinéraire, sinon vol d'oiseau, `approximate: true`).
- `cancellation` (course annulée) : `{ "by": "client" | "driver_no_show" | "admin", "at": "…", "feeCents": 1000, "rule": "immediate_after_grace", "paymentOutcome": "captured" | "released" | "none" | "failed" }`.
- `rating` : `{ "stars": 5 }` ou `null`.

### `GET /api/client/rides/{id}/cancel` — aperçu des frais
200 :
```json
{ "cancellable": true, "feeCents": 1000, "rule": "immediate_after_grace", "freeUntil": null, "totalCents": 9600,
  "message": "Annuler maintenant vous coûtera 10,00 €." }
```
`rule` : `no_driver` (aucun chauffeur : gratuit), `immediate_free` (dans les 5 min après acceptation), `immediate_after_grace` (frais fixes), `scheduled_free` (jusqu'à 1 h avant le départ), `scheduled_fee` (pourcentage du prix). `freeUntil` : fin de la gratuité (ISO) quand elle existe. `cancellable: false` (+ `code`) si la course est démarrée, terminée ou déjà annulée.

### `POST /api/client/rides/{id}/cancel`
Corps : `{ "dryRun": true }` (booléen strict, sinon 400) = même réponse que le `GET` ; sinon `{}` ou `{ "expectedFeeCents": 1000 }` (frais affichés ; s'ils diffèrent du calcul serveur → 409 `fee_changed` avec le nouveau montant, rien n'est annulé). **Des frais > 0 exigent `expectedFeeCents`** : absent ou `null` → 409 `fee_confirmation_required` (même forme que `fee_changed` : `newFeeCents`, `rule`, `message`), rien n'est annulé ni facturé ; sans frais, le montant reste facultatif.

Effets (transaction Firestore) : course `cancelled` (`cancelledBy: "client"`), sortie du pool, historique du chauffeur mis à jour, notification « course annulée » au chauffeur assigné. Paiement : frais 0 → empreinte libérée ; frais > 0 → encaissement partiel du montant des frais sur l'empreinte (le reste est libéré) ; carte enregistrée sans empreinte → frais notés « à encaisser » (admin). Part chauffeur des frais (80 %) écrite dans `driverRides/{chauffeur}/rides/{course}` (`driverShareCents`, `cancellationFeeCents`) ; 20 % Izymoto. Les frais ne dépassent jamais l'empreinte autorisée. Course payée par l'**entreprise** (`paidBy: "company"`) : le solde de la société est recrédité du prix moins les frais (`paymentOutcome: "refunded_company"`) et le budget du membre libéré (même période), jamais le portefeuille personnel. Paiement mixte ou déjà encaissé : 409 `contact_support`. **Idempotente** : rappeler renvoie le même résultat ; un paiement resté en échec est retenté.

200 : `{ "status": "cancelled", "feeCents": 1000, "rule": "immediate_after_grace", "paymentOutcome": "captured" }`
Erreurs : 404 ; 409 `not_cancellable` (`ride_started`, `already_completed`), `fee_changed`, `fee_confirmation_required` ; 429 ; 502 `payment_provider_failed` (course annulée, paiement à retenter : rappeler la route).

### Annulation automatique faute de chauffeur (D-038)
Course de l'appli sans chauffeur 10 minutes après la commande (immédiate), ou à l'heure prévue (réservation) : annulée sans frais (`status: "cancelled"`, `cancellation: { by: "no_driver", rule: "no_driver_expired", feeCents: 0 }`), empreinte libérée (même règlement que l'annulation sans frais, réessayé tant qu'il n'a pas abouti), retirée du pool, push « Aucun chauffeur disponible. Aucune somme n'est débitée. » (une seule fois). Un chauffeur ne peut plus l'accepter (409 `EXPIRED`). Déclencheurs, idempotents : lecture `GET /api/client/rides` et `…/{id}`, tentative d'acceptation, tâche `GET /api/cron/expire-rides` (`Authorization: Bearer <CRON_SECRET>` ; `vercel.json` : quotidienne en Hobby, à passer à `*/5 * * * *` sur Vercel Pro).

Limite connue (provisoire, décision de Fayssal) : le pool chauffeur est lu en direct dans Firestore par l'appli Chauffeur, sans route serveur ; une course échue peut donc rester visible jusqu'au prochain déclencheur (lecture client, tentative d'acceptation, cron). Un chauffeur qui tente de l'accepter reçoit 409 `EXPIRED`. Exclues de l'expiration automatique : paiement mixte (`paymentMethod: "hybrid"`) et empreinte déjà encaissée (`captured`). Nouvelle tentative de règlement au plus une fois par minute.

### `POST /api/client/rides/{id}/share` et `DELETE …/share`
`POST` : crée (ou renvoie) le lien de partage de la course du compte, tant qu'elle est en attente, acceptée ou en cours. 200 : `{ "url": "https://<domaine>/t/<jeton>", "token": "…" }`. Jeton aléatoire de 256 bits (seule son empreinte est stockée). `DELETE` : révoque. Erreurs : 404, 409 `not_shareable` (course terminée ou annulée).
Vue JSON de la même page : `GET /t/{jeton}/vue` (sans connexion, `no-store`, `noindex`) → 200 `{ "view": { "status", "stepLabel", "driverFirstName", "moto": { "brand", "model", "color", "plate" }, "etaAt", "etaApproximate" } }` ; lien inconnu, malformé, révoqué ou course terminée : 404 `{ "code": "unavailable" }` identique. Utilisée par l'appli Client quand un lien `/t/{jeton}` qui n'est pas le sien s'ouvre dans l'appli (liens universels, D-033).
Page publique `GET /t/{jeton}` (sans connexion, `noindex`) : moto (modèle, couleur), **plaque**, prénom du chauffeur, étape, heure d'arrivée estimée ; **jamais** le nom ou le téléphone du client, ni les adresses exactes. Lien mort (message neutre) dès que la course est terminée ou annulée, ou si le jeton est inconnu.

### `POST /api/client/rides/{id}/rating`
```json
{ "stars": 5, "comment": "Parfait" }
```
`stars` entier 1 à 5, `comment` facultatif ≤ 500 caractères. Une seule note par course, course terminée (`completed`) du compte. Le chauffeur ne voit jamais l'auteur ni une note individuelle : seule la moyenne des **N dernières** notes (N = `ratings.windowSize`, 50 par défaut, 20 au minimum) est écrite sur sa fiche (`drivers/{uid}.rating` : `average`, `count`, `windowSize`), **rien avant 10 notes, puis publication à la 10e et toutes les 5 nouvelles notes** ; `average` arrondie à 0,1 et `count` arrondi à la dizaine inférieure (0 tant que moins de 10 notes ; afficher « 10+ » pour 10, « 20+ » pour 20…). Les notes individuelles restent dans une collection serveur. 200 :
```json
{ "rated": true, "stars": 5, "suggestGoogleReview": true, "googleReviewUrl": "https://g.page/r/Cdn8LqQQF9TKEBM/review" }
```
Erreurs : 404 ; 409 `already_rated`, `not_completed` ; 400 `invalid_request`. `suggestGoogleReview` est vrai seulement à 5 étoiles **et** si `GOOGLE_REVIEW_URL` est valide (sinon `false` et `googleReviewUrl: null`).

### `GET /api/client/rides/{id}/receipt` — reçu (pas une facture, D-032)
Course **du compte** terminée et payée (`paymentState: paid`), ou annulée avec des frais encaissés (`cancellation.paymentOutcome: captured`) ; sinon 409 `receipt_unavailable` (message français). Course d'un autre compte, devis, identifiant inconnu ou forgé : 404 `not_found`. 200 :
```json
{ "rideId": "card_pi_…", "reservationId": "CMD-ABC123", "kind": "ride", "date": "2026-12-18T13:45:00.000Z", "depart": "…", "arrivee": "…",
  "amountCents": 9600, "currency": "EUR", "paymentMethod": { "kind": "card", "brand": "visa", "last4": "4242" },
  "driverFirstName": "Karim", "issuer": { "name": "Izymoto", "address": "25 Rue de Ponthieu, 75008 Paris", "email": "contact@izymoto.com" } }
```
`kind` : `ride` (montant encaissé, sinon prix) ou `cancellation_fee` (frais encaissés, `driverFirstName: null`). `paymentMethod.kind` : `card` (marque et 4 derniers chiffres relus chez Stripe, `null` si indisponibles), `wallet`, `company`, `unknown`. Du chauffeur : le prénom seulement. Aucun identifiant de paiement ni de compte.

Pages publiques `/t/{jeton}` et `/t/{jeton}/vue` : 30 lectures par minute et par adresse IP (hachée, jamais stockée en clair), au-delà 429 avec `Retry-After` (la page affiche « Trop de demandes »). Le jeton figure dans l'URL : il apparaît donc dans les journaux d'accès (Vercel, proxys) ; il est à usage limité (révocable, expire à la fin de la course) et n'est jamais écrit dans nos propres journaux applicatifs. Le téléphone du chauffeur n'est renvoyé que s'il est au format E.164 valide. `/.well-known` ne liste que les paquets de l'environnement courant (`VERCEL_ENV=production` : `com.izymoto.client`, sinon `.staging`) et exclut `/t/*/vue` des liens universels.

## 7. Lieux enregistrés

Sous-collection `users/{uid}/savedPlaces/{id}`, **API seulement** (règles inchangées : refus par défaut). 20 lieux au plus (`savedPlacesMax`). `kind` : `home` et `work` (un seul de chaque, le second remplace le premier) ou `other`.

- `GET /api/client/saved-places` → `{ "places": [ { "id", "kind", "label", "address", "lat", "lng", "createdAt" } ] }`
- `POST /api/client/saved-places` `{ "kind": "home", "label": "Domicile", "address": "…", "lat": 48.85, "lng": 2.35 }` → 200 `{ "place": {…} }` ; 409 `limit_reached`
- `PUT /api/client/saved-places/{id}` (mêmes champs) ; `DELETE /api/client/saved-places/{id}` → `{ "deleted": true }` ; 404 si le lieu n'est pas au compte.
`label` 1 à 40 caractères, `address` 1 à 300, coordonnées valides.

## 8. Notifications (push, `app: "client"`)
Envoyées par le serveur à chaque étape (le texte ne contient aucune donnée personnelle) ; `data.type` et `data.bookingId` sont fournis :
`ride_accepted` (chauffeur trouvé), `ride_en_route`, `ride_arrived`, `ride_started`, `ride_completed`, `ride_cancelled` (annulation par l'admin ou client absent), `payment_action_required` (confirmation bancaire d'une empreinte différée). Les jetons s'enregistrent par les routes existantes `/api/push/register` (`app: "client"`) et `/api/push/verify`.

### Client absent (route chauffeur `POST /api/rides/no-show { bookingId }`)
Conditions : chauffeur assigné **actif** (relu dans la transaction, sinon 403) ; attente écoulée = `max(arrivée du chauffeur, heure de départ prévue) + noShowWaitMinutes` (sinon 409 `no_show_too_early` avec `availableAt`) ; dernière position `rideLocations` de moins de 2 min à moins de 300 m du départ (sinon 409 `not_on_site`) ; la distance et l'âge de la position sont journalisés. Frais : 50 % du prix (10 € au moins, plafonnés à l'empreinte), part chauffeur 80 %.

## 9. Variables d'environnement serveur (noms seulement)
Clé Stripe `sk_live_` refusée hors production (`VERCEL_ENV !== "production"`) : toute route `/api/client/*`, la route client absent et les intentions `client_app` du webhook répondent 503 `payment_unavailable` / sont ignorées.

`GOOGLE_REVIEW_URL` (nouvelle, non secrète : lien https d'avis Google proposé après une note de 5 étoiles ; absente = aucune invitation), `GOOGLE_MAPS_SERVER_API_KEY` (adresses ; à défaut `GOOGLE_ROUTES_API_KEY`), `GOOGLE_ROUTES_API_KEY` (itinéraires), `STRIPE_SECRET_KEY`, `RESEND_API_KEY` (existantes), `NEXT_PUBLIC_SITE_URL` (lien de partage ; à défaut `https://izymoto.com`), `APPLE_TEAM_ID` (existante : aussi pour l'appli Client) et `ANDROID_CLIENT_SIGNING_CERT_SHA256` (nouvelle, non secrète : empreintes SHA-256 de la clé de signature de l'appli Client, séparées par des virgules ; liste `com.izymoto.client.staging` et `com.izymoto.client` dans `/.well-known/assetlinks.json`), `STRIPE_EPHEMERAL_KEY_API_VERSION` (facultative, version d'API de la clé éphémère du SDK Stripe de l'appli).
