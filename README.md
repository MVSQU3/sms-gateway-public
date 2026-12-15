# SMS Gateway

Une passerelle SMS personnelle : un téléphone Android (conçu et testé sur un Samsung Galaxy S10e, Android 12) envoie les SMS demandés par vos applications backend, via une API REST. Pas de fournisseur SMS à payer : vous utilisez votre propre SIM.

Usage prévu : faible volume, un seul téléphone, une seule SIM (codes OTP, alertes, notifications).

**Ce que le projet ne fait pas** : le backend n'envoie jamais de SMS lui-même, ne renvoie jamais un SMS automatiquement, et ne contourne aucune sécurité d'Android.

## Sommaire
- [Fonctionnement](#fonctionnement)
- [Composants](#composants)
- [Intégrer la passerelle (SDK et API)](#intégrer-la-passerelle-sdk-et-api)
- [Statuts d'un SMS](#statuts-dun-sms)
- [Installation et exécution](#installation-et-exécution)
- [Sécurité](#sécurité)
- [Limites connues](#limites-connues)
- [Documentation](#documentation)
- [Licence](#licence)

## Fonctionnement

```
 Votre backend ──HTTPS──▶ Backend SMS Gateway ◀──WebSocket (WSS)── Agent Android ──▶ SMS (SIM)
 (SDK ou REST)            (API REST + PostgreSQL)                  (service au premier plan)
```

1. Votre application enregistre une demande : `POST /api/v1/messages` avec une clé d'idempotence. Le backend répond `202` et stocke la demande (`PENDING`).
2. L'agent Android, connecté en WebSocket, reçoit la tâche. La demande passe en `PROCESSING` **avant** la transmission : si la connexion tombe, la demande n'est jamais renvoyée (pas de doublon, `UNKNOWN` au bout d'un délai).
3. L'agent envoie le SMS avec `SmsManager` et remonte `SENT`, puis `DELIVERED` ou `FAILED`.
4. Votre application consulte l'état avec `GET /api/v1/messages/{id}` (ou `waitForMessage` du SDK).

## Composants

| Dossier | Contenu |
|---|---|
| [`backend/`](backend) | API REST et serveur WebSocket de l'agent. Node.js 24, TypeScript, Fastify, PostgreSQL (migrations SQL dans `backend/migrations`). Authentification par clé API et par token d'agent (empreintes SHA-256, jamais en clair), limitation de débit, quota quotidien, purge du texte des messages. |
| [`app/`](app) | Agent Android en Kotlin (vues XML, minSdk 31) : service au premier plan, client WebSocket (OkHttp), base Room des tâches, envoi `SmsManager`, démarrage au boot, notification de déconnexion. La logique métier est du code pur dans `domain/`. |
| [`sdk/node/`](sdk/node) | SDK Node.js / TypeScript `sms-gateway-client` : sans dépendance d'exécution, ESM et CommonJS, validation locale, erreurs typées, idempotence, suivi `waitForMessage`. |
| [`docs/`](docs) | Spécification ([PRD](docs/PRD.md)), [architecture](docs/ARCHITECTURE.md), décisions ([ADR](docs/adr)), [guide d'intégration](docs/integration.md), [déploiement](docs/deploy.md), contrat [OpenAPI](docs/openapi.json). |

Organisation du code Android (`app/src/main/java/com/smsgateway/`) : `ui` (écran), `domain` (règles pures, testées sans Android), `sms` (envoi et accusés), `agent` (service, WebSocket, boot, veille), `storage` (Room), `device` (permissions, SIM, batterie).

## Intégrer la passerelle (SDK et API)

Avec le SDK, depuis un backend Node.js 18 ou plus :

```ts
import { SmsGatewayClient } from "sms-gateway-client";

const sms = new SmsGatewayClient({
  baseUrl: process.env.SMS_GATEWAY_URL!,
  apiKey: process.env.SMS_GATEWAY_API_KEY!,
});

const { messageId } = await sms.sendMessage({
  to: "+225XXXXXXXXXX",
  message: "Votre code de vérification est 123456",
  idempotencyKey: "otp-12345", // une clé par intention d'envoi, enregistrée avant l'appel
});

const { message, delivered } = await sms.waitForMessage(messageId);
const gateway = await sms.getGatewayStatus();
```

Le package n'est pas publié sur npm : `npm pack` dans `sdk/node` crée une archive à installer. Détails, gestion des erreurs et idempotence : [README du SDK](sdk/node/README.md). Pour les autres langages : [OpenAPI](docs/openapi.json) et [guide d'intégration](docs/integration.md) (exemples cURL).

**Jamais depuis un navigateur ou une application mobile** : la clé API permet d'envoyer des SMS à vos frais.

Règles à connaître : numéros en E.164 strict (`+` suivi de 8 à 15 chiffres, premier chiffre non nul), message de 1 600 unités UTF-16 au plus, en-tête `Idempotency-Key` obligatoire (1 à 255 caractères). Le texte des messages n'est ni journalisé ni renvoyé par l'API.

## Statuts d'un SMS

| Statut | Sens | Définitif |
|---|---|---|
| `PENDING` | en attente du téléphone (peut durer jusqu'à 24 h, puis `FAILED` / `EXPIRED`) | non |
| `PROCESSING` | transmis à l'agent, pas encore de résultat | non |
| `SENT` | parti du téléphone, **réception non prouvée** | non |
| `DELIVERED` | accusé de réception : la seule preuve | oui |
| `FAILED` | échec, avec un motif (`failureReason`) | oui |
| `UNKNOWN` | aucun résultat après un délai : le SMS a pu partir. Un résultat tardif le remplace. | non |

## Installation et exécution

Prérequis : Node.js 24 (backend), PostgreSQL 18, JDK 17 ou plus et Android SDK (application), un téléphone Android 12 ou plus avec une SIM.

### Backend

```bash
cd backend
npm ci
cp .env.example .env      # puis renseigner DATABASE_URL (jamais de secret dans le dépôt)
npm run migrate up        # applique les migrations SQL (DATABASE_URL requise)
npm run create-key -- mon-application      # clé API (affichée une seule fois)
npm run create-agent-token -- mon-telephone # token de l'agent (affiché une seule fois)
npm run dev               # ou : npm run build && npm start
```

`GET /health` répond `{"status":"ok"}`. Réglages par variables d'environnement (port, limites de débit, quota quotidien `DAILY_LIMIT`, fuseau, rétention du texte, `TRUST_PROXY`…) : voir [`backend/.env.example`](backend/.env.example). Une image Docker est fournie ([`backend/Dockerfile`](backend/Dockerfile)). Mise en production derrière HTTPS/WSS (exemple avec Coolify) : [docs/deploy.md](docs/deploy.md).

### Application Android

```bash
./gradlew assembleDebug                     # APK dans app/build/outputs/apk/debug/
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Dans l'application : accorder la permission SMS, saisir l'adresse du backend (`wss://…` en production ; le build debug autorise le clair vers `localhost` et une IP locale à régler dans `app/src/debug/res/xml/network_security_config.xml`), le token de l'agent et les indicatifs autorisés (liste vide : tout est refusé). Build release signé (keystore et mots de passe par variables d'environnement, jamais dans le dépôt) : [docs/deploy.md](docs/deploy.md).

### SDK

```bash
cd sdk/node
npm ci && npm test && npm run build
npm pack                  # crée sms-gateway-client-<version>.tgz
```

## Tests

| Composant | Commandes | Remarque |
|---|---|---|
| Backend | `npm test`, `npm run lint`, `npm run typecheck` | Les tests d'intégration exigent `TEST_DATABASE_URL` : une base **jetable**, vidée (`DROP SCHEMA`) à chaque test. Ne la pointez jamais vers une base utilisée. |
| Android | `./gradlew testDebugUnitTest`, `./gradlew lintDebug` | Tests unitaires JVM. |
| SDK | `npm test`, `npm run lint`, `npm run typecheck`, `npm run build` | `fetch` simulé et serveur HTTP local : aucune passerelle ni base nécessaire, aucun SMS envoyé. |

Une compilation ou des tests verts ne prouvent pas qu'un SMS part : cela se vérifie par un envoi réel sur un téléphone.

## Sécurité
- Clés API et tokens d'agent : seule l'empreinte SHA-256 est stockée ; la valeur n'est affichée qu'à la création.
- Aucun secret dans le dépôt : configuration par variables d'environnement, keystore de signature et `.env` ignorés par git.
- Le texte des messages est effacé après traitement ou expiration, masqué dans les logs, absent de logcat.
- Limitation de débit par clé, frein sur les échecs d'authentification par adresse, quota quotidien.
- Build release : `wss://` seulement, pas de trafic en clair.
- Signalez une faille en privé au propriétaire du dépôt plutôt que dans un ticket public.

## Limites connues
- Un seul téléphone, une seule SIM, un seul processus backend (limiteur de débit en mémoire).
- Pas de webhook : le suivi se fait en interrogeant l'API.
- La tenue de la connexion de l'agent après une longue veille écran éteint n'est pas garantie sur tous les appareils (voir [ADR 0016](docs/adr/0016-maintien-de-l-agent-en-veille.md)).
- Pas de supervision intégrée : un téléphone déconnecté ne prévient personne, sauf la notification de l'application.

## Documentation
[PRD](docs/PRD.md) · [Architecture](docs/ARCHITECTURE.md) · [Décisions (ADR)](docs/adr) · [Intégration](docs/integration.md) · [Déploiement](docs/deploy.md) · [OpenAPI](docs/openapi.json) · [Références Android](docs/references.md)

## Licence
MIT, voir [LICENSE](LICENSE).
