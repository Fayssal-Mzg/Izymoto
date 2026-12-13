# Rapport — lot « IBAN journalisé » (2026-12-13)

**Verdict : TERMINÉ — VALIDÉ AVEC RÉSERVES** (recette staging ; lecture brute de l'IBAN par l'admin acceptée comme écart temporaire D-024, décision de Fayssal du 2026-12-13).
Branche `lot/IBAN-journalise` (base 3ad2828 = fin de M3e), commits locaux non poussés, **aucune règle déployée** : 2d4ad49, 3af6cee, 8aeaaac, ef270c7, 622c7e1 (implémentation), 6b751e4 (tests QA), f148b4d (aller-retour 1), 1b8f199 (aller-retour 2). Plan : `docs/plans/2026-12-13-lot-IBAN-journalise.md`.

## Livré
- **Règles (bloc `match /drivers/{uid}` seulement)** : `bank` et `bankChangeQuota` ne s'écrivent plus depuis le client (chauffeur ni admin) ; création = `bank` vide ou absent pour tout le monde ; **suppression de fiche interdite depuis le client** (Admin SDK seulement).
- `POST /api/driver/bank` : uid du jeton ; validation IBAN (ASCII, mod 97, longueurs SEPA), BIC, titulaire ; connexion < 5 min exigée sauf première saisie d'un compte `pending` sans IBAN ; statuts `pending` / `active` seulement ; 3 changements / 24 h ; fiche + `auditLogs` dans la même transaction ; e-mail au chauffeur avec les 4 derniers caractères ; jamais d'IBAN complet dans les réponses, le journal, les e-mails ou les journaux d'erreurs.
- Admin : `GET` clair journalisé (`admin.bank.read`, `no-store`), `POST` avec connexion récente et motif, historique masqué ; fiche admin et profil chauffeur avec IBAN masqué et formulaires jamais préremplis ; invite de reconnexion.
- Mobile non modifié (`drivers/{uid}.bank.iban` conservé pour « Mes gains »).

## Vérifications
- Diff vide (vérifié par le chef) : `mobile/`, `middleware.js`, `lib/firebase/admin-server.ts`, `package.json`, verrous, index, `storage.rules`, webhooks, `lib/payments`, `lib/wallet`. `firestore.rules` : 2 blocs modifiés, tous dans `match /drivers/{uid}`.
- `npm test` complet : **1363 verts / 39 fichiers** ; `tsc` propre. Mobile : 834 verts (témoin). `npm run lint` inutilisable (antérieur).
- Sécurité : BLOQUANT (2 hautes) → aller-retour 1 et 2 : création admin, connexion récente, quota, ASCII, journaux, suppression client fermés. Reste le point ci-dessous. QA : VALIDÉ AVEC RÉSERVES (concurrence, uid hostiles, confidentialité du journal testés).

## Lecture brute par l'admin — écart temporaire D-024 (décision de Fayssal)
La liste admin des chauffeurs (et `getDriverProfile`) télécharge en clair l'IBAN complet de **tous** les chauffeurs, sans journal ; idem par la console Firebase. Le tableau « Qui voit quoi » prévoit « Oui, journalisé ». Antérieur au lot. Options : (a) collection serveur seule pour l'IBAN complet (lot dédié, touche « Mes gains ») ; (b) écart temporaire daté dans DECISIONS.md jusqu'à (a). Recommandation : (b) maintenant, (a) avant le premier versement.

## Réserves basses
Motif admin (texte libre) conservé après pseudonymisation ; pas de limite de débit sur les échecs de validation ni sur les GET admin ; le chauffeur reçoit toujours sa propre fiche complète (IBAN compris) dans son navigateur / l'appli.

## Déploiement (Fayssal seul) — site et routes AVANT les règles
1. Staging site (avec `RESEND_API_KEY`) + recette : inscription jusqu'au RIB, changement depuis le profil (reconnexion mot de passe et Google), e-mail, `auditLogs` masqué, fiche admin (masqué, affichage journalisé, historique, motif, IBAN partagé), 4e changement = 429, « Mes gains ».
2. Staging règles : comparer avec la production, `npx firebase deploy --only firestore:rules --project izymoto-staging-1dec9`, vérifier qu'une écriture directe de `bank` et une suppression de fiche sont refusées, profil et inscription toujours fonctionnels.
3. Production site, recette rapide. 4. Production règles. Retour arrière : règles d'abord.

## Questions ouvertes
Versements manuels ou Stripe Connect (Q8) ; délai de sécurité 48-72 h après changement d'IBAN (lot versements) ; durée de conservation du journal ; politique de confidentialité inexacte (« IBAN jamais sur nos serveurs ») à corriger après avis juridique.
