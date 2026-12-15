# ADR 0002 — ViewModel et interface SmsSender

- **Statut** : Acceptée
- **Date** : 2026-11-25

## Contexte
La validation, l'agrégation multipart et les statuts doivent être testables sans appareil. Le cahier demande de séparer présentation, logique, accès Android, sans abstraction injustifiée.

## Options envisagées
1. **ViewModel + interface `SmsSender`** — + logique testable par JUnit, réutilisable pour l'agent / − 3 à 4 fichiers de plus.
2. **Tout dans l'Activity** — + le plus court / − validation et statuts non testables, à réécrire ensuite.

## Décision
ViewModel, `domain` en code pur, `SmsManager` derrière l'interface `SmsSender`, un seul module Gradle.

## Conséquences
- Positives : tests rapides, base réutilisable pour la phase agent.
- Négatives / risques : légère complexité pour un POC.
- Garde-fous : pas de framework d'injection, pas de modules multiples.
