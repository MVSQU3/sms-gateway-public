# ADR 0001 — Interface en vues XML classiques

- **Statut** : Acceptée
- **Date** : 2026-11-25

## Contexte
Un seul écran simple. Le cahier laisse le choix entre Jetpack Compose et une solution native adaptée.

## Options envisagées
1. **Jetpack Compose** — + moderne, peu de code, réutilisable pour le tableau de bord / − build plus lourd, plus de dépendances.
2. **Vues XML classiques** — + moins de dépendances, build léger, suffisant pour un écran / − plus verbeux, à revoir si le tableau de bord grandit.

## Décision
Vues XML classiques (choix du propriétaire, contre la recommandation Compose).

## Conséquences
- Positives : moins de dépendances, conforme à « ne pas surarchitecturer ».
- Négatives / risques : migration éventuelle plus tard si le tableau de bord (phase 5) devient riche.
- Garde-fous : la logique reste dans `domain` et le ViewModel, donc l'interface est remplaçable sans toucher au reste.
