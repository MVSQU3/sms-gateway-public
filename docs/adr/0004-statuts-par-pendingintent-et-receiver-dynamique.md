# ADR 0004 — Statuts par PendingIntent et receiver dynamique

- **Statut** : Acceptée ; le receiver dynamique est remplacé par l'ADR 0014 (#35)
- **Date** : 2026-11-25

## Contexte
Il faut distinguer déclenché, SENT, FAILED et DELIVERED (RG-04). SENT n'est pas une preuve de réception. Android 12 impose de préciser la mutabilité des PendingIntent.

## Options envisagées
1. **PendingIntent explicites + receiver enregistré dynamiquement** — + simple, lié à l'envoi en cours, intents limités à l'app / − un accusé tardif arrivé après fermeture de l'app est perdu.
2. **Receiver déclaré dans le manifeste** — + reçoit les accusés tardifs / − liaison résultat ↔ envoi plus complexe, inutile avec un journal en mémoire.

## Décision
Option 1, un requestCode et un identifiant d'envoi uniques par envoi et par segment, flag d'immutabilité à confirmer dans la doc officielle d'Android 12 avant implémentation.

## Conséquences
- Positives : mécanique minimale pour valider le modèle de statuts.
- Négatives / risques : accusé tardif perdu ; sera réexaminé avec la persistance Room à la phase 4.
- Garde-fous : test réel obligatoire de SENT et DELIVERED sur le S10e.

## Mise à jour (#7, 2026-11-25)
- Un PendingIntent d'envoi (SENT) reste `FLAG_IMMUTABLE`. Celui de livraison est `FLAG_MUTABLE` : avec `FLAG_IMMUTABLE`, DELIVERED n'est pas apparu sur le S10e (SENT seul) ; avec `FLAG_MUTABLE`, DELIVERED est apparu (test réel). Hypothèse : le système ajoute le rapport de statut (`pdu`) à l'intent, ce que l'immutabilité empêche. Non confirmé par la doc officielle ; la preuve est le test réel.
- Atténuation : intent explicite (action unique par segment + `setPackage` de l'app), receiver non exporté.
- Un segment = un requestCode et une action uniques. Un receiver par envoi, retiré dès un échec ou quand tous les segments sont envoyés et livrés. Sans accusé, il reste jusqu'à `close()`.
- DELIVERED reste optionnel selon l'opérateur : sans accusé, le statut reste SENT sans erreur (RG-04).
