# Architecture — SMS Gateway (M0 : POC Android autonome ; M1 : backend)

Ce document décrit l'application Android (M0, livrée) puis, en fin de document, le backend de M1 (ADR 0006 et 0007). Échafaudage du backend livré (#12), schéma PostgreSQL et migrations (#13), domaine E.164 et statuts (#14) : `GET /health`, configuration par variables d'environnement. RG-05 levée le 2026-11-25 (changement n° 1). Fiabilité hors premier plan : ADR 0005. API documentée dans `docs/openapi.json`, preuve de bout en bout dans (note de pilotage non publiée) (#19).

## Vue d'ensemble
```
Écran (Activity + vues XML)
   │ observe / actions
ViewModel ── PhoneNumberValidator, MessageValidator (code pur)
   │         StatusAggregator (code pur : segments -> statut global)
   │         SmsLog (en mémoire, aperçu masqué)
   ▼
SmsSender (interface)  ──►  AndroidSmsSender
                              │ SmsManager (sendTextMessage / sendMultipartTextMessage)
                              │ PendingIntent explicites (envoi immuable, livraison mutable)
                              ▼ résultats via SmsStatusReceiver (manifeste, non exporté)
                         SIM -> réseau
```

## Stack
| Couche | Choix | ADR |
|---|---|---|
| Langage / build | Kotlin, Gradle (wrapper), JDK 17, minSdk 31, cible S10e Android 12 | — |
| Interface | Vues XML classiques, une Activity | 0001 |
| Structure | ViewModel + interface `SmsSender`, un seul module | 0002 |
| État SIM | `TelephonyManager.simState`, sans `READ_PHONE_STATE` | 0003 |
| Statuts | PendingIntent explicites + receiver au manifeste | 0004, 0014 |
| Tests | JUnit local pour le code pur, test manuel réel sur S10e | ci-dessous |

## Modules (packages dans un seul module Gradle)
- `ui` : MainActivity, layout XML, affichage des états et du journal.
- `domain` : validateurs, `StatusAggregator`, modèle `SmsStatus` (TRIGGERED, SENT, FAILED, DELIVERED), `SmsLog`. Aucune dépendance Android.
- `sms` : `SmsSender` (interface), `AndroidSmsSender` (SmsManager, PendingIntent), `SmsStatusReceiver` (accusés).
- `device` : lecture de l'état permission et SIM.

## Modèle de données
**M3 (ADR 0012)** : Room côté agent (une ligne par tâche, jamais le texte, déduplication par `taskId`, résultats sans `ack` réémis) et (livré par #32) statut `UNKNOWN` côté backend : `PROCESSING` sans résultat après `UNKNOWN_AFTER_MS` (10 min par défaut) passe `UNKNOWN`, `body` purgé, résultats tardifs acceptés, aucune retransmission ; balayage au démarrage de l'écoute puis chaque minute.

**Reprise de l'agent (#35, ADR 0012 et 0014)** : à la connexion, une tâche `RECEIVED` ou `SENDING` laissée par un ancien process passe `UNKNOWN` et remonte au backend, sans appel à `SmsManager`. Un accusé arrivé après la mort du process est rattaché à sa tâche par le `taskId` porté dans l'intent ; pour un SMS en plusieurs segments, seul l'échec est alors retenu.

**Limite quotidienne (#33, RG-12)** : `DAILY_LIMIT` (défaut 200) demandes acceptées par jour, toutes clés API confondues (un seul téléphone). `POST /api/v1/messages` répond 429 `{error, code:"DAILY_LIMIT"}` avec `Retry-After` jusqu'à minuit local, sans créer de ligne ni stocker le texte. Le jour commence à minuit du fuseau `DAILY_LIMIT_TZ` (IANA, défaut `Europe/Paris`, heure d'été comprise ; horloge de la base). Compté : toutes les demandes créées depuis ce minuit, tous statuts (`UNKNOWN` inclus, il a peut-être été envoyé), sauf `FAILED/EXPIRED`. Un rejeu d'idempotence ne consomme rien. Contrôle et insertion sont sérialisés par un verrou consultatif PostgreSQL. `GET /gateway/status` expose `dailySent` et `dailyLimit`.
**M3 (ADR 0013, #38)** : `BootReceiver` (non exporté, `BOOT_COMPLETED` seul, donc après le premier déverrouillage) reprend la connexion et le service seulement si l'utilisateur avait activé l'agent (`AgentActivation` : « Connecter » active, « Déconnecter », un changement d'adresse quitté, un remplacement ou une révocation désactivent) ; un refus de démarrage est signalé à la prochaine ouverture, sans nouvelle tentative. Exemption d'optimisation de batterie sur bouton (dialogue direct, liste des réglages en repli), car un service de premier plan n'exempte pas de Doze.
Actuellement : aucune persistance (journal en mémoire). Entrée de journal : id, numéro, horodatage, aperçu masqué, statut, motif d'échec. Un envoi multipart porte N segments ; le statut global est calculé par `StatusAggregator` : FAILED si un segment échoue ; SENT quand tous les segments sont SENT ; DELIVERED quand tous sont livrés.

**Limites de l'agent (#36, RG-12)** : indépendamment du backend, l'agent refuse avant `SmsManager` un numéro hors de sa liste d'indicatifs (saisie sur le téléphone ; vide = tout refuser), puis tout envoi au-delà de 200 segments par 24 h ou de 25 par minute (fenêtres glissantes comptées dans Room). Motifs `PREFIX_NOT_ALLOWED`, `AGENT_DAILY_QUOTA`, `AGENT_RATE_LIMIT` (ADR 0009, complément #36).

## Flux critiques
Envoi : validation (RG-01) → permission et SIM prêtes → entrée « déclenché » → `SmsManager` avec PendingIntents (action unique par envoi et par segment) → réception SENT par segment (`Activity.RESULT_OK` ou `RESULT_ERROR_*`) → éventuel DELIVERED. Erreur : validation, permission, SIM, modem ou réseau → FAILED avec motif ; aucun renvoi automatique (évite les doublons). DELIVERED absent : le statut reste SENT.

## Sécurité
Permissions déclarées : `SEND_SMS`, et depuis #27 `INTERNET` et `POST_NOTIFICATIONS` (ADR 0010). Aucun contournement (RG-02). Aucun contenu de message dans logcat ni dans le journal en clair (RG-03). Intents explicites limités à l'application. Le manifeste `debug` n'exporte aucun composant (ADR 0005, `DebugManifestTest`). Aucun secret dans le dépôt.

## Stratégie de tests
- JUnit local : validation E.164, message vide, masquage, agrégation multipart, transitions de statuts.
- Réel sur le S10e (obligatoire) : permission, envoi simple, multipart, accusé de livraison, mode avion, SIM absente si possible.
- Les tests instrumentés ne remplacent pas le test réel ; compilation verte ≠ SMS envoyé.

## Déploiement et environnements
APK de débogage installé par `adb install -r` ; méthode finale décidée après les résultats d'US-02. Commandes : `./gradlew assembleDebug`, `./gradlew testDebugUnitTest`, `adb install -r app/build/outputs/apk/debug/app-debug.apk`, `adb logcat`.

## Points à vérifier avant ou pendant le POC (docs officielles puis appareil)
- Exigence d'immutabilité des PendingIntent sous Android 12, et compatibilité avec les callbacks SmsManager.
- Obtention effective de `SEND_SMS` après `adb install` sur One UI 4.1.

# Backend (M1) — API REST + PostgreSQL

Local uniquement. Le backend enregistre les demandes d'envoi ; il n'envoie jamais de SMS lui-même (RG-06) et ne parle pas au téléphone en M1. Pas de WebSocket ni d'agent en M1 ; M2 les ajoute en local (changement n° 2, PRD §9). Protocole : ADR 0009 ; permissions Android et trafic en clair : ADR 0010.

## Vue d'ensemble
```
Application cliente ── HTTP + clé API ──► Fastify (backend/)
                                            │ routes : validation de schéma, authentification, limite de débit
                                            ▼
                                         domaine pur : E.164, statuts et transitions
                                            │
                                            ▼
                                         dépôt SQL (pg, requêtes paramétrées) ──► PostgreSQL
```

## Stack
Node.js + TypeScript strict, Fastify, `pg` sans ORM, `node-pg-migrate`, Pino, Vitest, ESLint (ADR 0006). Code dans `backend/`, paquet npm indépendant de l'application Android. Le domaine n'importe ni Fastify ni `pg`.

## Modèle de données (livré en #13)
- `messages` : `id` (uuid), `to_number` (E.164), `body` (nullable, purgé : ADR 0007), `status` (PENDING, SENT, DELIVERED, FAILED), `failure_reason`, `idempotency_key`, `api_key_id` (NOT NULL), `created_at`, `updated_at`, `sent_at`, `delivered_at`. Unicité `(api_key_id, idempotency_key)` : l'idempotence est par clé API (#13). Table `api_keys` : `key_hash` unique (haché), `label`, `created_at`, `revoked_at`. Migration : `backend/migrations/`.

## API prévue (M1)
| Route | Rôle | Issue |
|---|---|---|
| `GET /health` | Santé du service, sans authentification | #12 |
| `POST /api/v1/messages` | 202 + `messageId` + `PENDING` ; 400 si entrée invalide ; idempotence | #15 |
| `GET /api/v1/messages/:id` | 200 `{messageId, to, status, failureReason, createdAt, updatedAt, sentAt, deliveredAt}` (jamais `body`) ; 404 si inconnu ou d'une autre clé API ; 400 si identifiant mal formé | #16 |
| `GET /api/v1/messages` | 200 `{items, limit, offset}` (items comme `GET /:id`, jamais `body`) ; tri `createdAt` décroissant ; `limit` 1 à 100 (20), `offset` ≥ 0, `status`, `from` inclus et `to` exclu (ISO 8601, UTC sans fuseau) ; 400 si invalide ou `from` ≥ `to` | #17 |
Toutes les routes `/api/v1` exigent une clé API (`Authorization: Bearer` ou `X-API-Key`, 401 sinon, même réponse pour clé absente, inconnue ou révoquée) et sont limitées en débit par clé (429 + `Retry-After`) : #18, ADR 0008. Clé créée par `npm run create-key -- <label>`, stockée hachée (SHA-256).

## Règles
- E.164 strict identique à l'application (RG-01) ; message vide rejeté ; validation avant toute écriture.
- Statuts : `PENDING` à la création ; SENT ≠ livré, seul DELIVERED prouve la réception (RG-04). Transitions autorisées (`backend/src/domain/status.ts`, #14) : PENDING→SENT, PENDING→FAILED, SENT→DELIVERED, SENT→FAILED ; DELIVERED et FAILED sont terminaux ; tout le reste est refusé (dont PENDING→DELIVERED et même statut→même statut).
- Une clé d'idempotence ne crée jamais deux demandes (RG-08) ; contrainte d'unicité en base.
- Contenu : stocké en clair, purgé à la fin de l'envoi, jamais dans les logs ni dans les réponses (ADR 0007, RG-07).
- Configuration par variables d'environnement ; aucun secret dans le dépôt.

## Agent (M2) — WebSocket, ADR 0009
```
Téléphone (agent, OkHttp) ── WS + Bearer token agent ──► GET /agent/ws (@fastify/websocket)
        ▲ task {taskId, messageId, to, body}                  │ PENDING → PROCESSING (atomique)
        └─ taskAck / result (SENT, FAILED, DELIVERED) / heartbeat 30 s ──► table messages
```
- Trames JSON `{v:1, type, ...}` : `task`, `ack` (accuse un `result`) côté backend → agent ; `taskAck` (sans effet sur le statut), `result` (`reason` = code énuméré), `heartbeat` côté agent → backend. `PROCESSING` est posé avant l'envoi de `task` ; le statut est ajouté au backend par #22.
- Token agent `smsgw_agent_…`, haché SHA-256 dans `agent_tokens`, révocable, distinct des clés API ; en-tête `Authorization`, jamais dans l'URL ; 401 identique dans tous les cas.
- Connexion unique : la seconde remplace la première (fermeture 4001). Aucune trame reçue pendant 3 intervalles : fermeture 4002 ; token révoqué détecté au heartbeat : 4003.
- RG-09 : une tâche `PROCESSING` n'est jamais retransmise. RG-10 : `body` seulement dans `task`, masqué dans les logs.
- Local, en clair ; WSS avec le VPS (hors M2).

## Tests
Vitest ; code pur testé en unitaire ; routes et dépôt testés contre une vraie base PostgreSQL de test (unicité d'idempotence, migrations rejouables). Preuve de bout en bout par scénario curl consigné dans le rapport M1 (#19).

### Agent Android (#27)
- `domain` : `AgentConnection` (états, heartbeat, reconnexion), `ReconnectBackoff`, `parseAgentEndpoint`, `disconnectNotice` — code pur testé.
- `agent` : `OkHttpAgentTransport`, `AgentController` (vit avec le processus ; service au premier plan en #28), `AgentConfigStore`, `DisconnectNotifier`.
- Trafic en clair en debug seulement, vers `localhost` et l'IP du PC de développement (`app/src/debug/res/xml/network_security_config.xml`).
