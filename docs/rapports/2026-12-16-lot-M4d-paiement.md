# Lot M4d — Paiement dans l'appli Client (2026-12-16)

**Branche** : `lot/M4d-paiement` (5b64faf → 056e7c3 QA → c600b18 aller-retour 1), fusionnée dans `lot/M4-client`.
**Classement** : SENSIBLE (argent). Décisions : D-034, D-037 (provisoire). Contrat : `docs/api/client-v1.md` §5.

## Livré
- Feuille de paiement Stripe (carte enregistrée réutilisable, Google Pay en mode test), montant fourni par le serveur, `expectedTotalCents` seul envoyé.
- Gestion de `price_changed`, devis expiré, `already_authorized`, numéro non vérifié, paiement indisponible, annulation, carte refusée.
- Un seul paiement à la fois ; reprise de `finalize` au lancement ; retour 3-D Secure transmis à Stripe sans navigation.
- Serveur : `setup_intent.succeeded` (intents de l'appli) crée la réservation d'une carte enregistrée par le même chemin idempotent que `finalize`.
- Garde des clés Stripe (test hors production, live en production, clés secrètes refusées).

## Vérifications
- QA : VALIDÉ AVEC RÉSERVES (49 tests appli + 23 tests serveur hostiles, 3 défauts faibles corrigés). Sécurité : VALIDÉ AVEC RÉSERVES, puis contre-relecture de l'aller-retour 1 : VALIDÉ AVEC RÉSERVES.
- Lot : suite serveur 2095/2095, suite mobile 1316/1316 (Chauffeur inclus), `tsc` et typecheck OK.

## Réserves
- Rien n'a tourné sur appareil : feuille de paiement, Google Pay, 3-D Secure, reprise après fermeture forcée.
- Webhook : pas de nouveau contrôle « compte devenu chauffeur/admin » ; App Check absent (D-037).

## À faire par Fayssal
- Stripe (mode test) : abonner le webhook de staging à `setup_intent.succeeded` (puis en production le moment venu).
- EAS : `EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY` = clé `pk_test_` (déjà en place en preview).
