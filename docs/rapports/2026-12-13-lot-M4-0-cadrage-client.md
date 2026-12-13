# Rapport — lot M4-0 « cadrage de l'appli Client » (2026-12-13)

**Verdict : TERMINÉ — porte 1 validée le 2026-12-13 (D-025).** Branche locale `lot/M4-cadrage-client` (depuis f360d6b), documents seulement.

- Livré : `docs/plans/2026-12-13-appli-client-feuille-de-route.md` (inventaire des fonctions client du site, périmètre v1 / plus tard, réutilisation, lots M4a → M5 avec critères, 7 questions) ; D-025 dans DECISIONS.md (validée avec les réponses de Fayssal) ; bilan de l'appli Chauffeur rendu à Fayssal.
- Constats nouveaux : l'e-mail de confirmation de réservation part du navigateur (EmailJS, identifiants dans le code) ; aucune annulation ni facture côté client ; aucune carte réutilisable ; mise à disposition non réservable ; les notifications client sont prêtes côté serveur mais jamais enregistrées.
- Rien de payant, aucun projet Expo ou Firebase créé, aucune dépendance ajoutée, aucune règle ni déploiement.
- Suite : porte 1 de Fayssal, puis M4a (serveur) et M4b (socle), après création de l'appli Firebase staging `com.izymoto.client.staging` et du projet EAS « izymoto-client » par Fayssal.
