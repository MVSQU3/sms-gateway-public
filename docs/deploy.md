# Déploiement avec Coolify (#41)

Décisions : [ADR 0017](adr/0017-deploiement-via-coolify.md) (remplace l'ADR 0015). **Déployé le 2026-12-02** (preuve : SMS réel `DELIVERED` via le serveur, avec le build debug de l'application). Coolify tourne sur `<IP_PANNEAU_COOLIFY>` ; l'application est déployée sur `<IP_SERVEUR>`. Ne collez jamais une variable d'environnement, une clé ou un token dans une conversation ou un ticket.

Les écrans de Coolify changent selon la version : les noms de champs ci-dessous viennent de sa documentation en ligne et sont à confirmer dans le panneau.

## 0. Avant de commencer
1. **DNS** (zone `example.com`, chez votre registrar) : enregistrement `A`, sous-domaine `sms`, vers **`<IP_SERVEUR>`** (le serveur de destination, pas celui du panneau). Pas d'`AAAA`. Vérifier : `nslookup sms.example.com 1.1.1.1`. Configuré et vérifié le 2026-12-02 (résout vers `<IP_SERVEUR>`).
2. **Serveur de destination** : ajouté dans Coolify (clé SSH sans phrase de passe), validé, proxy démarré. Ports **80 et 443** ouverts au pare-feu du serveur et à celui de l'hébergeur, et libres (le proxy de Coolify les prend). Le pare-feu doit aussi autoriser le panneau (`<IP_PANNEAU_COOLIFY>`) sur le port SSH.
3. **Dépôt GitHub** `MVSQU3/sms-gateway-public` relié à Coolify (application GitHub ou clé de déploiement si le dépôt est privé).
4. **Point ouvert de l'ADR 0017** : retour arrière (disponibilité d'une image précédente dans Coolify). Migrations : à la main (décision du 2026-12-02). Création des accès : scripts compilés dans l'image.

## 1. Base PostgreSQL
Dans Coolify, ressource **PostgreSQL 18** sur le serveur `<IP_SERVEUR>`, **sans port public** (désactiver « rendre accessible publiquement »). Laisser Coolify générer l'utilisateur et le mot de passe. Copier l'**URL interne** de la ressource pour l'étape suivante.

## 2. Application
Ressource **Application**, source GitHub, branche `main`, build pack **Dockerfile**.

| Champ | Valeur |
|---|---|
| Répertoire de base | `/backend` |
| Fichier Dockerfile | `/Dockerfile` (dernière étape : `runtime`) |
| Port exposé | `3000` |
| Domaine | `https://sms.example.com` |
| Déploiement automatique | **désactivé** |
| Vérification de l'état | commande dans le conteneur : `node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"` |

Variables d'environnement (modèle : `backend/.env.example`) :

| Variable | Valeur |
|---|---|
| `DATABASE_URL` | URL interne de la base de l'étape 1 |
| `HOST` | `0.0.0.0` |
| `PORT` | `3000` |
| `TRUST_PROXY` | `uniquelocal` |
| `AUTH_FAILURE_MAX`, `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`, `AGENT_HEARTBEAT_MS`, `BODY_RETENTION_MS`, `UNKNOWN_AFTER_MS`, `DAILY_LIMIT` | valeurs par défaut du modèle, sauf choix contraire |
| `DAILY_LIMIT_TZ` | fuseau du propriétaire (par exemple `Africa/Abidjan`) |

Un seul processus : ne pas passer à plusieurs réplicas (limiteur de débit en mémoire, agent à connexion unique).

## 3. Migrer et démarrer
1. Lancer le déploiement depuis Coolify.
2. Ouvrir le terminal du conteneur de l'application et appliquer les migrations :

```bash
node_modules/.bin/node-pg-migrate -m migrations up
```

3. Contrôler :

```bash
curl -fsS https://sms.example.com/health    # {"status":"ok"}
```

Certificat absent : DNS pas propagé, port 80 fermé, ou domaine pointant vers le mauvais serveur ; voir les journaux du proxy dans Coolify.

**Vérifier l'adresse vue par le backend.** Depuis le PC, ouvrir `https://sms.example.com/health`, puis lire les journaux de l'application dans Coolify et chercher `remoteAddress`. La requête venue du PC doit porter son **adresse publique IPv4**. Une adresse privée (`10.…`, `172.…`) signifie que le proxy ne transmet pas la bonne adresse : tous les clients partageraient le même frein d'authentification, et un inconnu pourrait bloquer l'agent. Corriger avant d'ouvrir le service (voir la page « Applications See the Docker Gateway IP Instead of the Client IP » de la documentation de Coolify).

## 4. Créer les accès
Chaque valeur n'est affichée qu'une fois. Une clé par application cliente. Les scripts doivent être lancés depuis le terminal du conteneur, avec `DATABASE_URL` déjà définie :

```bash
node dist/cli/create-agent-token.js s10e
node dist/cli/create-key.js mon-application
```

Révoquer : `node dist/cli/revoke-key.js <api|agent> <libellé>`. Donner un libellé différent à chaque accès et **noter chaque révocation hors du serveur** (voir la restauration).

Après `AUTH_FAILURE_MAX` échecs d'authentification (60 par minute par défaut), l'adresse reçoit des 429, même avec une clé valide, jusqu'à la fin de la fenêtre.

Téléphone : adresse `wss://sms.example.com`, token agent, indicatifs autorisés (vide : tout est refusé). Build release signé : voir « Build release signé » ci-dessous.

### Build release signé (application du téléphone)
- **Keystore créé par le propriétaire, hors dépôt** (`*.keystore` et `keystore.properties` sont ignorés par git), sauvegardé à part : sans lui, aucune mise à jour future de l'application n'est possible. Exemple : `keytool -genkeypair -keystore <fichier>.keystore -alias <alias> -keyalg RSA -keysize 2048 -validity 10000`.
- **Secrets par l'environnement** : `SMSGW_STORE_FILE`, `SMSGW_STORE_PASSWORD`, `SMSGW_KEY_ALIAS`, `SMSGW_KEY_PASSWORD` (ou `keystore.properties` à la racine : `storeFile`, `storePassword`, `keyAlias`, `keyPassword`). Sans clé complète, `./gradlew assembleRelease` s'arrête avec un message : jamais d'APK non signé ni signé avec la clé debug.
- **Construire** : `./gradlew assembleRelease`, APK dans `app/build/outputs/apk/release/app-release.apk`. Contrôles : `apksigner verify`, et l'APK ne contient ni `debuggable`, ni `networkSecurityConfig` : le clair (`ws://`) est impossible, seul `wss://` passe (ADR 0010, 0011). Réduction de code (R8) désactivée pour ce premier release : non éprouvée.
- **Remplacer l'application du téléphone** : l'application installée est signée avec la clé debug, `adb install -r` échouera (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`). Il faut la **désinstaller**, ce qui efface la configuration de l'agent (adresse, token, indicatifs) et la base Room locale : s'assurer qu'aucune tâche n'est en cours (aucun `PENDING` ou `PROCESSING` côté backend), puis réinstaller, ressaisir le token et accorder la permission SMS.

## 5. Sauvegarde et restauration
Dans la ressource PostgreSQL de Coolify : onglet de sauvegarde, planification quotidienne, **destination : le serveur lui-même** pour l'instant (décision du 2026-12-02, aucun S3 disponible ; cela ne protège pas contre la perte du serveur), à compléter plus tard par un **stockage S3-compatible hors du serveur** (ajouté dans les stockages S3 de Coolify, connexion validée). Les sauvegardes contiennent des numéros et le texte des demandes encore en attente : bucket privé, accès limité au propriétaire. Une sauvegarde ne s'exécute que si la base tourne.

**Avant d'ouvrir le service : essayer une restauration** sur une base de test.

### Restauration
Remplace toute la base. Utiliser la procédure de restauration de Coolify (ou `pg_restore` depuis le terminal de la base) avec le fichier choisi, **application arrêtée**. Ensuite :

1. **Refaire les révocations.** La restauration réactive toute clé et tout token révoqués après la sauvegarde. Les relever dans la liste notée hors du serveur et relancer, application toujours arrêtée mais `DATABASE_URL` disponible :

```bash
node dist/cli/revoke-key.js <api|agent> <libellé>
```

Les accès créés après la sauvegarde ont disparu : les recréer (étape 4) et les redistribuer.

2. **Neutraliser les demandes en attente** (RG-09) : elles ont pu partir après la sauvegarde. Les passer en `UNKNOWN`, qui n'est jamais retransmis, depuis le terminal de la ressource PostgreSQL :

```bash
psql -U <utilisateur> -d <base> -c "update messages set status = 'UNKNOWN', body = null, updated_at = now() where status in ('PENDING', 'PROCESSING')"
```

Les demandes créées après la sauvegarde ont disparu avec leurs clés d'idempotence : prévenir les applications clientes de **ne pas les rejouer** sans vérifier, sinon le SMS repart.

3. Redémarrer l'application depuis Coolify.

## 6. Mettre à jour
1. Prendre une sauvegarde manuelle de la base (ressource PostgreSQL de Coolify) et noter l'heure.
2. Lancer le déploiement manuel depuis Coolify.
3. Appliquer les migrations de l'étape 3, point 2.
4. Contrôler `/health` et l'état de l'agent (`GET /api/v1/gateway/status`).

**Retour arrière sans migration** : redéployer la version précédente depuis Coolify (disponibilité de cette fonction à vérifier, point ouvert de l'ADR 0017).

**Retour arrière avec migration** : ne pas relancer l'ancienne version sur le nouveau schéma. Restaurer la sauvegarde prise avant la mise à jour (section 5), puis redéployer la version précédente.

## Reste avant #41 validé
Fait le 2026-12-02 : DNS et ports, déploiement, adresse cliente vérifiée, certificat réel, SMS réel passé par le serveur avec `DELIVERED`, sauvegarde `daily` locale et essai de restauration sur une base de test (fichier `.dmp` envoyé par « Import Backup » de la base de test, jamais de la vraie). Reste : stockage hors du serveur, build release signé et remplacement de l'application du téléphone, ADR 0017 acceptée (retour arrière à vérifier, healthcheck Coolify), #39 et #40.

Pour le healthcheck de Coolify : l'image n'a pas `curl` mais `wget`. Utiliser la commande de la section 2 si le champ « commande » existe ; sinon un test HTTP sur `127.0.0.1:3000/health` (pas `localhost`, qui peut résoudre en IPv6).
