# Lot M4f — Après la course, sans facturation (2026-12-16)

**Branche** : `lot/M4f-apres-course` (95d3dbb → 72b2901 QA → 33c8b57 aller-retour 1 → 7edb992 contrat), fusionnée dans `lot/M4-client`.
**Classement** : SENSIBLE (données perso, notes). Décisions : D-032, D-036, D-040 (provisoire).

## Livré
- Note 1 à 5 + commentaire, à la fin de course et depuis l'historique ; invitation à l'avis Google après 5 étoiles.
- Mes courses (à venir / passées, pagination), détail (trajet, chauffeur, montant, frais, paiement, Noter, Reçu, Recommander, Annuler, Aide).
- Reçu `GET /api/client/rides/{id}/receipt` (sa course, terminée et encaissée ou frais encaissés), partage texte.
- Recommander : référence `{rideId, point}` relue par le serveur, mêmes contrôles qu'un devis.
- Lieux : ajouter, renommer (« Autre »), supprimer.

## Vérifications
- QA : VALIDÉ AVEC RÉSERVES (41 tests serveur + 36 appli hostiles ; 5 défauts faibles corrigés). Sécurité : VALIDÉ AVEC RÉSERVES, contre-relecture de l'aller-retour 1 : VALIDÉ AVEC RÉSERVES.
- Lot : suite mobile 1503/1503 (Chauffeur inclus), tests serveur ciblés verts, `tsc` OK. Suite complète après fusion : voir commit.

## Réserves
- Rien n'a tourné sur appareil (étoiles, clavier, lien d'avis, partage du reçu, Recommander).
- Staging : une fiche chauffeur notée avant ce lot pourrait garder une moyenne publiée à 5 notes ; à nettoyer par un script admin avant toute bascule (aucune course de l'appli notée à ce jour à notre connaissance).
- Reçu : mentions légales à compléter, remboursements partiels non déduits.

## À faire par Fayssal
- Vercel Preview : `GOOGLE_REVIEW_URL` = `https://g.page/r/Cdn8LqQQF9TKEBM/review`.
- Comptable : mentions du reçu (raison sociale, SIRET, TVA).
