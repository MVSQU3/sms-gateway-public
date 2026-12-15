# ADR 0003 — État de la SIM par TelephonyManager.simState

- **Statut** : Acceptée
- **Date** : 2026-11-25

## Contexte
US-06 demande un indicateur de disponibilité de la SIM. Chaque permission dangereuse supplémentaire élargit la surface et les restrictions.

## Options envisagées
1. **`TelephonyManager.simState`** — + aucune permission en plus, suffit pour prête / absente / verrouillée / − peu de détails.
2. **`READ_PHONE_STATE` en plus** — + service, opérateur / − seconde permission dangereuse, inutile pour le POC.

## Décision
`TelephonyManager.simState`, sans `READ_PHONE_STATE`. À reconsidérer seulement si le test réel montre une information manquante.

## Conséquences
- Positives : une seule permission déclarée (`SEND_SMS`).
- Négatives / risques : l'état « pas de réseau » est connu seulement via l'échec d'envoi.
- Garde-fous : toute nouvelle permission passe par un ADR.
