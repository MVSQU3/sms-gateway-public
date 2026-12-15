# ADR 0011 — Déploiement du backend sur un VPS (HTTPS/WSS) en M3

- **Statut** : Acceptée (décision du propriétaire le 2026-11-25, #29)
- **Date** : 2026-11-25

## Contexte
M2 prouve la chaîne complète en local : API, WebSocket en clair sur le réseau local (ADR 0009 et 0010), agent sur le S10e. La question posée par #29 : déployer le backend sur un VPS avant la fin de M2, ou en M3.

## Décision
Le déploiement VPS HTTPS/WSS est fait en **M3**, pas en M2.

## Raisons
- M2 reste local : le trafic en clair est limité au build debug et à l'hôte du PC (ADR 0010), rien n'est exposé sur Internet.
- Le déploiement apporte des sujets propres : nom de domaine, certificat TLS, WSS côté OkHttp, retrait de l'exception de trafic en clair, exposition publique de l'API (limitation de débit, durcissement), sauvegarde de la base, supervision.
- Il vaut mieux le faire avec le débit et le quota quotidien de l'agent (M3), et après la preuve Doze en longue durée, plutôt que mélanger deux risques dans M2.

## Conséquences
- Tant que le VPS n'existe pas : usage local uniquement, aucun token agent ni clé API ne sort du réseau local.
- À l'arrivée du VPS : l'exception `cleartextTrafficPermitted` est retirée, les tokens sont renouvelés, un ADR de déploiement détaille l'infrastructure.
