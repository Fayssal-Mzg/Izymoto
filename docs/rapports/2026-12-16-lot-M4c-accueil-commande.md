# Rapport — lots M4c-0 et M4c « accueil et commande » de l'appli Client (2026-12-16)

**Verdict : TERMINÉ — VALIDÉ AVEC RÉSERVES** (QA et sécurité). Branche `lot/M4c-accueil-commande` (7546884 fondations, d12c1a0 accueil/commande, 5459180 tests QA, e2e8bcb aller-retour 1), fusionnée dans `lot/M4-client`. Cadre : D-025, D-027, D-028, D-030, D-032, D-033.

## Livré (`mobile/apps/client`)
- Charte (#0E2620, #68D1BF), composants (gros bouton, puces, feuille du bas, barre de recherche), carte plein écran (Google sur Android avec `GOOGLE_MAPS_ANDROID_API_KEY`, fond neutre sans clé ; Apple Maps sur iOS).
- Position au premier plan seulement, écran d'explication avant la demande système, refus géré ; manifeste iOS à jour.
- Accueil : « Où allez-vous ? », raccourcis Domicile / Travail / CDG / Orly / Gare du Nord / Gare de Lyon, menu ; plus aucun lien vers le site (fin de la 404).
- Recherche (départ par géocodage inverse serveur, autocomplétion serveur, dernières adresses, lieux), lieux enregistrés, proposition (itinéraire, prix ferme du serveur, durée, Maintenant / Plus tard à l'heure de Paris, options repliées, un seul bouton « Commander » ou « Demander un devis »), devis renouvelé avant expiration.
- Client API typé (`/api/client/*` seulement, Bearer, https strict, délais, erreurs du contrat `docs/api/client-v1.md`).

## Vérifications
- Suite mobile : **1145 tests verts** (Chauffeur et shared inchangés), dont 88 tests hostiles QA ; typecheck ; `tsc` racine ; `expo export` Android.
- Diff vide sur `mobile/packages`, `mobile/apps/chauffeur`, `app/`, `lib/`, règles ; verrou : ajouts seulement.
- Sécurité : VALIDÉ AVEC RÉSERVES (2 moyennes + 5 basses corrigées) ; QA : 18 défauts corrigés.

## Réserves
- `redirect: "error"` probablement ignoré par le `fetch` de React Native : à vérifier sur appareil (risque faible, base fixée au build).
- Tout le parcours dépend du serveur M4a (en cours) et de la clé Google Maps (accord de Fayssal en attente).
- Rendu, saisie, heure de Paris sous Hermes : à tester sur téléphone.
