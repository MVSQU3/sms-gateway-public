# ADR 0015 — Infrastructure du backend sur le VPS (préparation de #41)

- **Statut** : Remplacée par l'[ADR 0017](0017-deploiement-via-coolify.md) (2026-12-02, déploiement via Coolify). Texte conservé pour mémoire ; rien n'avait été déployé.
- **Date** : 2026-11-30

## Contexte
L'ADR 0011 place le déploiement HTTPS/WSS en M3 et demande un ADR d'infrastructure. Le propriétaire dispose d'un VPS Ubuntu avec Docker et du domaine `example.com` (DNS chez votre registrar). Le nom retenu, `sms.example.com`, n'existe pas encore. On ne sait pas encore si un proxy occupe les ports 80 et 443.

## Décision
- **Docker Compose** (`deploy/compose.yml`) : PostgreSQL 18 (version locale, ADR 0006), migrations jouées avant le démarrage, backend relancé automatiquement.
- **Images construites sur le VPS** depuis une archive du dépôt (`git archive`) : pas de registre d'images, et aucun identifiant GitHub sur le serveur.
- **Exposition** : la base n'a aucun port publié. Le backend n'écoute que sur la boucle locale du VPS. Seul le proxy est public.
- **TLS** : Caddy, activé par profil, si les ports 80/443 sont libres. Sinon le proxy existant est réutilisé (WebSocket à relayer).
- **Secrets** : `deploy/.env` sur le VPS seulement (règle du projet : aucun secret dans le dépôt). Clés et tokens créés sur le serveur, jamais repris de l'environnement local.
- **Sauvegarde** : `deploy/sauvegarde.sh`, planifié par cron.

## Alternatives écartées
- Node et PostgreSQL installés directement sur Ubuntu : Docker est déjà présent et le retour arrière est plus simple.
- Registre d'images et déploiement par CI : le dépôt n'a pas de CI.

## Conséquences et limites
- Un seul processus backend : le limiteur de débit est en mémoire (ADR 0008) et l'agent a une connexion unique (ADR 0009).
- Le backend croit l'adresse transmise par le proxy (`TRUST_PROXY`, ADR 0008 complément #41). Mal réglé, tous les clients partagent le frein d'authentification : à vérifier au déploiement. IPv4 seulement.
- Pas de supervision ni d'alerte : un téléphone déconnecté ne prévient personne.
- Les sauvegardes restent sur le VPS tant qu'elles ne sont pas copiées ailleurs.
- Une migration n'est pas annulée au retour arrière : restaurer la sauvegarde prise avant la mise à jour. Une restauration réactive les accès révoqués depuis : la procédure impose de refaire les révocations.
- Si la base redémarre, le backend peut s'arrêter (aucun écouteur d'erreur sur le pool) ; Docker le relance.
- L'exception de trafic en clair n'existe que dans le build debug ; le téléphone devra recevoir un build release signé, non traité ici.
