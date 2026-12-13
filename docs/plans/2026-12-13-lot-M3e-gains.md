# Lot M3e — Gains estimés du chauffeur (appli)

Date : 2026-12-13 · Porte 1 : cadrage D-023 (« gains estimés », IBAN non modifiable) · Classement : **SENSIBLE** (montants, IBAN)
Base : `lot/M3c-documents` (b12b931) · Branche : `lot/M3e-gains`
Agents : `mobile-expo` (tout le lot), puis `securite-reviewer` + `qa-tests`.
**Aucun changement serveur, aucune modification des règles Firestore/Storage, aucun index, aucune dépendance.** Si l'un devient nécessaire : arrêt et question.

## 0. Arbitrages
- Pas de nouvelle route : l'appli lit `driverRides/{uid}/rides` (règles existantes : lecture par le chauffeur, écriture serveur seule).
- Calcul identique au tableau de bord du site : statuts `completed_by_driver` + `completed`, somme de `driverShareCents` écrit par le serveur à l'acceptation. **L'appli ne recalcule jamais la commission** (pas de repli `prix × 0,8`).
- Périodes Semaine (lundi → dimanche) et Mois (civil), navigation vers le passé uniquement.
- IBAN affiché masqué (`FR76 •••• 1234`), aucun bouton de modification, renvoi vers « Aide ».
- Choix prudent provisoire (Q2) : course terminée avec paiement `failed` ou `released` = **hors total**, listée « Paiement non abouti — non comptée » (écart volontaire au site).

## 1. Référence côté site (lecture seule)
- `lib/rides/pool.ts:12` `COMMISSION_RATE = 0.2` ; `sharesFor` l.83-87 (centimes entiers, part chauffeur = total − round(total × 0,2)).
- Part figée à l'acceptation (`lib/rides/actions.ts:92-100`), effacée à la libération, jamais recalculée (supplément, capture partielle).
- Historique `driverRides/{uid}/rides/{bookingId}` (`pool.ts:119-152`) : `bookingId, reservationId, departZone, arriveeZone, reservationDate, createdAt, status, paymentStatus, prix, driverShareCents, updatedAt`, resynchronisé à chaque transition (actions, admin, webhook via `refreshRidePoolSafe`).
- Site : `app/chauffeur/page.tsx:39-45, 154-160` (libellé « Cumul brut » trompeur) ; `drivers/{uid}.stats.totalEarningsCents` jamais écrit — ne pas l'utiliser.
- IBAN : `drivers/{uid}.bank.iban` ; lisible par le chauffeur lui-même (« Les siens »).

## 2. Données de l'appli
- Courses : écoute `driverRides/{uid}/rides` (même requête que « Mes courses », `orderBy createdAt`), filtre de période dans l'appli.
- IBAN : `subscribeDriverPayoutAccount(uid)` sur `drivers/{uid}` qui ne transmet que `{ ibanMasked }` ; l'IBAN complet ne sort jamais de la fonction (ni état, ni journal, ni erreur). Écoute ouverte seulement sur l'écran « Mes gains ».
- Aucune écriture.

## 3. Logique partagée — `mobile/packages/shared/src/earnings.ts`
- `rides.ts` : `paymentStatus: string | null` ajouté à `HistoryRide` / `hydrateHistoryRide` ; `driverShareCents` retenu seulement si entier fini ≥ 0, sinon `null`.
- `EARNING_STATUSES = ["completed_by_driver", "completed"]` ; `EXCLUDED_PAYMENT = ["failed", "released"]`.
- `periodBounds(kind, offset ≤ 0, now)` → `{ start (inclus), end (exclu), label }`, heure locale, « Semaine du 7 au 13 déc. 2026 », « Décembre 2026 ».
- `rideEarningDate(ride)` : `reservationDate`, sinon `createdAt`, sinon `null` (hors période).
- `earningsFor(rides, bounds)` → `totalCents, collectedCents, pendingCents, countedRides, counted[]` avec `state` = `collected` (`completed`) | `pending` (`completed_by_driver`, y compris `action_required`) | `notCounted` (paiement exclu) | `unknownAmount` (part `null`). Somme en centimes entiers.
- `maskIban(value)` : nettoyage espaces/majuscules ; `[A-Z0-9]` seulement, ≥ 15 caractères, sinon `null` ; 4 premiers + « •••• » + 4 derniers ; jamais plus de 8 caractères réels.

## 4. Écran `mobile/apps/chauffeur/app/gains.tsx`
- Accès : bloc `kind === "active"` de `_layout.tsx` ; bouton « Mes gains » dans `index.tsx` ; **aucun lien profond** (liste blanche inchangée, testée).
- Données : petit `useHistoryRides(uid)` (n'ouvre pas la lecture des `bookings` complets) + `subscribeDriverPayoutAccount`.
- Contenu : sélecteur Semaine | Mois, ‹ › (› désactivée sur la période en cours) ; « Gains estimés : 412,80 € », « dont encaissés … · en attente d'encaissement … », nombre de courses ; mention toujours visible « Montants estimés à partir de vos courses terminées, après commission Izymoto de 20 %. Le montant effectivement versé fait foi. » (taux = constante d'affichage testée contre `COMMISSION_RATE`) ; liste (date, `reservationId`, zones, prix, part chauffeur, badge d'état) ; vide : « Aucune course terminée sur cette période. » ; « Compte de versement » : IBAN masqué ou « Non renseigné », « Pour modifier vos coordonnées bancaires, contactez Izymoto. » + bouton vers `/aide`. Aucun champ de saisie.
- Erreurs : messages génériques (`listenErrorMessage`), jamais de texte brut. Montants lus en toutes lettres (`accessibilityLabel`).

## 5. Questions pour Fayssal (argent — défauts provisoires appliqués)
1. Compter `completed_by_driver` (en sous-total « en attente ») ? Oui provisoirement.
2. `failed` / `released` exclus, `action_required` en attente ?
3. Part non recalculée après supplément / capture partielle (serveur, hors lot) ?
4. TVA : `prix` TTC ou HT ? (`lib/firebase/admin.ts:165` traite `prix` comme HT.) Préciser dans l'écran ?
5. Frais déduits ? Pourboires, frais d'annulation reversés ?
6. Date de référence (course / fin / encaissement) et fuseau (téléphone ou Europe/Paris) ?
7. IBAN masqué ou rien ? **La politique de confidentialité affirme l'IBAN « jamais sur nos serveurs » alors qu'il est dans `drivers/{uid}.bank`** ; le site le laisse modifier sans journal (lot « IBAN journalisé »).
8. Site (hors lot) : libellé « Cumul brut », `stats.totalEarningsCents` jamais écrit, alignement de la règle Q2.

## 6. Hors lot
`lib/rides/**`, routes, webhook, paiement, middleware, auth, règles, index ; corrections du site ; versements réels.

## 7. Tests (vitest, `packages/shared`)
- `earnings.test.ts` : statuts comptés/exclus ; `failed`/`released` → `notCounted`, `action_required` → `pending` ; parts hostiles (`null`, négatif, `NaN`, `Infinity`, décimal, chaîne) → `unknownAmount` ; somme exacte sur 1 000 courses ; bornes (lundi 00:00 inclus, lundi suivant exclu, dimanche 23:59, changements d'heure 29/03/2026 et 25/10/2026, fins de mois, février 2028) ; `offset` > 0 refusé ; repli `createdAt` ; `prix` jamais utilisé pour une part ; taux d'affichage = `COMMISSION_RATE` de `lib/rides/pool.ts` (test miroir).
- `maskIban` : `FR7630006000011234567890189` → `FR76 •••• 0189` ; espaces/minuscules ; vide, `null`, nombre, objet, 14 caractères, caractères spéciaux → `null` ; ≤ 8 caractères réels.
- `hydrateHistoryRide` : `paymentStatus` absent → `null`.
- `subscribeDriverPayoutAccount` (Firestore simulé) : seul `{ ibanMasked }` est transmis.
- Garde : `gains` réservé à `active` ; `deepLinks` n'accepte aucun chemin `gains`.

## 8. Commits (`mobile-expo`)
1. M3e-1 logique partagée + tests. 2. M3e-2 écran, hook, layout, bouton. 3. M3e-3 tests croisés. 4. M3e-4 README.

## 9. Critères d'acceptation
1. Tests et types verts ; `expo-doctor` sans nouvel échec ; `package.json` / verrou inchangés.
2. `git diff` hors `mobile/` et `docs/` vide.
3. Staging : 1 `completed` (80,00 €), 1 `completed_by_driver` (40,00 €), 1 `cancelled`, 1 `completed_by_driver` paiement `failed`, 1 `in_progress` → « Semaine » : total 120,00 €, encaissés 80,00 €, en attente 40,00 €, course en échec « non comptée », annulée et en cours absentes.
4. Chaque part affichée = `driverShareCents` de `driverRides`.
5. Bornes de semaine respectées ; › désactivée sur la période en cours.
6. Mention « estimés — le montant versé fait foi » visible dans tous les états.
7. IBAN `XXXX •••• XXXX` ou « Non renseigné » ; aucun moyen de le modifier ; « Contacter Izymoto » → Aide.
8. Compte `pending` sans accès ; `izymoto-chauffeur://gains` n'ouvre rien.
9. Aucune écriture Firestore ; aucun IBAN complet dans les journaux.
10. Mode avion : écran lisible, mise à jour au retour du réseau.
