# ADR 0017 — Déploiement du backend via Coolify (#41)

- **Statut** : Proposée (décision du propriétaire du 2026-12-02 : déployer avec Coolify ; rien n'est encore déployé). **Remplace l'ADR 0015** (Docker Compose et Caddy).
- **Date** : 2026-12-02

## Contexte
Le propriétaire gère ses serveurs avec Coolify, installé sur `<IP_PANNEAU_COOLIFY>`. Le backend sera déployé sur un autre serveur, `<IP_SERVEUR>`, géré par ce Coolify. Le nom retenu reste `sms.example.com` (DNS chez votre registrar). L'ADR 0015 prévoyait Docker Compose, Caddy, une archive `git archive` et une sauvegarde par cron sur un seul VPS : il ne correspond plus.

## Décision
- **Application** : ressource Coolify, source **dépôt GitHub `MVSQU3/sms-gateway-public`**, branche `main`, build pack **Dockerfile** : répertoire de base `/backend`, fichier `Dockerfile`. La dernière étape du Dockerfile est `runtime` (serveur Node sans dépendances de développement, utilisateur `node`), donc aucune cible de build n'est à régler. Port 3000.
- **Serveur de destination** : `<IP_SERVEUR>`, ajouté dans Coolify (SSH) et validé. C'est le proxy de **ce** serveur (Traefik de Coolify) qui reçoit les ports 80 et 443 : l'enregistrement DNS `A` de `sms.example.com` pointe donc vers `<IP_SERVEUR>`, pas vers le serveur du panneau.
- **TLS et WebSocket** : Traefik de Coolify, certificat automatique pour le domaine de l'application. Traefik relaie les WebSocket sans réglage particulier ; les connexions longues de l'agent sont à vérifier à la mise en service.
- **Base** : ressource **PostgreSQL gérée par Coolify**, version 18 (comme l'ADR 0006), sur le même serveur, **sans port public**. Le backend reçoit l'URL interne dans `DATABASE_URL`.
- **Secrets et réglages** : variables d'environnement de l'application dans Coolify (modèle : `backend/.env.example`). Aucun secret dans le dépôt.
- **Contrôle de l'état** : vérification `GET /health` dans le conteneur ; ne prouve pas que la base est joignable.
- **Sauvegarde** : sauvegardes planifiées de la ressource PostgreSQL de Coolify, avec un essai de restauration avant de confier du vrai trafic. **Décision du propriétaire (2026-12-02)** : pour l'instant **sur le serveur lui-même** (aucun compte S3 disponible). Elles protègent d'une mauvaise manipulation ou d'une corruption, pas de la perte du serveur. Risque accepté : la base ne contient que le journal des SMS (texte seulement pendant l'attente) et des empreintes de clés, à recréer en quelques minutes. Un stockage S3-compatible hors du serveur sera ajouté si le service prend de l'importance.
- **Mises à jour** : déploiement **manuel** depuis Coolify. Le déploiement automatique sur chaque `push` de `main` reste désactivé : un `push` ne doit pas modifier la production ni lancer une migration sans accord.
- **Frein d'authentification** : `TRUST_PROXY=uniquelocal` (Traefik joint le conteneur par un réseau Docker privé). À vérifier à la mise en service : le backend doit voir l'adresse IPv4 publique du client. Pas d'enregistrement `AAAA` : Coolify documente que les clients IPv6 apparaissent sous l'adresse de la passerelle Docker si le réseau `coolify` n'a pas IPv6.
- **Retiré du dépôt** : `deploy/` (`compose.yml`, `Caddyfile`, `.env.example`, `sauvegarde.sh`), propres à l'ADR 0015. Le `Dockerfile` du backend reste.

## Points ouverts (à trancher avant la première mise en service)
1. **Migrations — décidé (2026-12-02) : à la main.** `node_modules/.bin/node-pg-migrate -m migrations up` dans le terminal du conteneur après chaque déploiement. Le serveur démarre avant la migration : les requêtes qui en dépendent échouent entre-temps. Migrer au démarrage reste possible plus tard (un seul processus backend, ADR 0008 et 0009).
2. **Création et révocation des accès — décidé (2026-12-02) : scripts compilés dans l'image.** Ils vivent dans `backend/src/cli/` et se lancent avec `node dist/cli/<script>.js` depuis le terminal du conteneur, sans `tsx` (test `backend/test/cli-build.test.ts`). La cible `outils` du Dockerfile est supprimée.
3. **Retour arrière.** Une version précédente de l'image est-elle conservée et redéployable dans cette version de Coolify ? À vérifier. Une migration n'est jamais annulée automatiquement.

## Alternatives écartées
- Docker Compose, Caddy et cron sur un seul VPS (ADR 0015) : abandonné, le propriétaire utilise Coolify.
- Application « Docker Compose » de Coolify avec `deploy/compose.yml` : plus de pièces à maintenir (proxy, base et sauvegarde en double de ce que Coolify fait déjà).
- Registre d'images et CI : le dépôt n'a pas de CI.

## Conséquences et limites
- Un seul processus backend : le limiteur de débit est en mémoire (ADR 0008) et l'agent a une connexion unique (ADR 0009). Ne pas mettre plusieurs réplicas.
- Pas de supervision ni d'alerte : un téléphone déconnecté ne prévient personne.
- Le panneau Coolify (`<IP_PANNEAU_COOLIFY>`) accède en SSH au serveur de destination : sa sécurité conditionne celle du backend.
- Une restauration réactive les accès révoqués depuis la sauvegarde : refaire les révocations (procédure dans `docs/deploy.md`).
- Le téléphone doit recevoir un build release signé en `wss://`. L'exception de trafic en clair n'existe que dans le build debug (ADR 0010).
- Le déploiement n'améliore pas la veille de l'agent : voir l'ADR 0016.
- Affirmations sur Coolify tirées de sa documentation en ligne (applications Dockerfile, serveurs distants, proxy, sauvegardes, IP cliente) et **non essayées** sur l'installation du propriétaire.
