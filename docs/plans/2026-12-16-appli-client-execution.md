# Appli Client — plan d'exécution (2026-12-16, D-032)

Fayssal lance le développement complet de l'appli Client tout de suite (remplace le calendrier de D-025 et D-029). Référence fonctionnelle : `2026-12-13-appli-client-feuille-de-route.md` (§4 principes, §5 parcours, §7 décisions D-028).

## Branches

- **`lot/M4-client`** : branche d'intégration = `lot/M3-recette` + socle M4b (`lot/M4b-socle-client`). Poussée pour avoir une prévisualisation Vercel fixe : `https://izymoto-git-lot-m4-client-merzouguifayssal-gmailcoms-projects.vercel.app`. L'appli Client de staging pointe dessus (`EXPO_PUBLIC_API_BASE_URL`).
- Un lot = une branche `lot/M4x-…` partie de `lot/M4-client`, fusionnée dans `lot/M4-client` une fois VALIDÉE (QA + sécurité). Jamais `main`, jamais la production.
- `lot/M3-recette` reste la base de la recette Chauffeur et n'est pas modifiée par ce programme ; ses corrections remontent dans `lot/M4-client` par fusion.

## Lots

| Ordre | Lot | Contenu | Agents |
| --- | --- | --- | --- |
| 1 | **M4a serveur** (M4a1 + M4a2) | Configuration `settings/pricing` (priorité, annulation, client absent, seuil devis) ; **devis serveur** (prix ferme forfait et hors forfait, itinéraire, durée) ; recherche d'adresses par le serveur (Places, clé jamais dans l'appli) ; commande depuis l'appli (prix recalculé, empreinte Stripe, PaymentSheet, carte enregistrée) ; e-mail de confirmation par le serveur ; fiche chauffeur publique de **sa** course ; position du chauffeur pour **sa** course ; annulation client avec frais ; lien de partage + page publique ; notes ; lieux enregistrés ; historique | dev-fullstack, qa-tests, securite-reviewer |
| 1 bis (parallèle) | **M4c-0 fondations appli** | Charte (#0E2620, #68D1BF), composants (feuille du bas, gros bouton, puces), carte plein écran (`react-native-maps`), position (`expo-location`), installation des dépendances natives | mobile-expo |
| 2 | **M4c accueil et commande** | « Où allez-vous ? », recherche, raccourcis aéroports et gares, lieux enregistrés, proposition (prix ferme, durée, maintenant / plus tard) | mobile-expo, qa-tests, securite-reviewer |
| 3 | **M4d paiement** | PaymentSheet Stripe, carte enregistrée, Google Pay (test), Apple Pay si le compte est prêt, portefeuille si solde | mobile-expo (+ dev-fullstack si serveur), qa-tests, securite-reviewer |
| 4 | **M4e attente et course** | Recherche d'un chauffeur, en route / arrivé / en course, moto en direct + heure d'arrivée, carte chauffeur (prénom, photo, modèle, plaque), Appeler, Annuler (frais D-028), Partager, notifications à chaque étape | mobile-expo, qa-tests, securite-reviewer |
| 5 | **M4f après course** (sans facturation) | Note 1-5 + avis Google après 5 étoiles, Mes courses (à venir / passées), détail, reçu (pas de facture), « Recommander » | mobile-expo, qa-tests, securite-reviewer |

Après chaque lot : rapport `docs/rapports/`, décisions dans `DECISIONS.md`, suite Chauffeur relancée (mobile + racine), nouvel APK Client de staging, tests sur téléphone pour Fayssal.

## Règles

- Staging uniquement (Firebase `izymoto-staging-1dec9`, Stripe test, prévisualisations Vercel). Les règles Firestore sont déployées sur staging **par Fayssal** (commande fournie) : le déploiement reste bloqué pour les agents.
- Le prix débité est toujours recalculé par le serveur. Les clés secrètes restent côté serveur.
- La recette Chauffeur passe avant tout.
