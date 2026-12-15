# ADR 0009 — Protocole WebSocket et authentification de l'agent (M2, #20)

- **Statut** : Acceptée (plan de #20 validé par le propriétaire le 2026-11-25)
- **Date** : 2026-11-25

## Contexte
M2 connecte le S10e (l'agent) au backend par WebSocket, en local seulement. Le backend n'envoie jamais de SMS lui-même (RG-06) : il pousse une tâche, l'agent l'exécute et remonte le résultat. Il faut fixer le format des messages, l'authentification de l'agent, la règle de connexion et les bibliothèques avant tout code (#22 à #29). Les permissions Android relèvent de #21.

## Décision
- **Transport** : WebSocket en clair sur le réseau local (WSS différé avec le VPS, hors M2). Un seul point d'entrée, `GET /agent/ws`.
- **Format** : trames texte JSON, enveloppe `{ "v": 1, "type": "<type>", ... }`. Une trame invalide, de version inconnue ou de type inconnu est ignorée et journalisée sans son contenu ; trois trames invalides d'affilée ferment la connexion (code 1008).
  - Backend → agent : `task` `{taskId, messageId, to, body}` ; `ack` `{taskId, status}` (le backend a enregistré ce `result` ; jamais envoyé en réponse à un `heartbeat`).
  - Agent → backend : `taskAck` `{taskId}` (tâche reçue : simple confirmation, **sans effet sur le statut**) ; `result` `{taskId, status: SENT | FAILED | DELIVERED, reason?}` ; `heartbeat` `{}` toutes les 30 s (configurable).
  - `reason` (FAILED) est un **code énuméré** (liste fixée en #24), jamais un texte libre ni un message d'exception : il ne peut pas porter de contenu de message (RG-10).
  - Un `result` répété pour une même transition est idempotent ; l'agent réémet à la reconnexion les `result` restés sans `ack`. Transitions : PENDING → PROCESSING → SENT / FAILED → DELIVERED (SENT → FAILED autorisé comme aujourd'hui) ; toute autre est refusée, journalisée sans contenu. Cela couvre un `result` pour une tâche non `PROCESSING` ou venant d'une connexion remplacée.
  - **Domaine** : `PROCESSING` n'existe pas encore dans le backend (domaine, enum, schéma). Il est ajouté par #22 (migration additive et transitions), avant le code du WebSocket (#23).
- **Authentification** : token agent opaque `smsgw_agent_` + 32 octets aléatoires (base64url), distinct des clés API (autre préfixe, autre table). Haché en SHA-256 dans `agent_tokens` (colonne unique, `revoked_at`), jamais stocké en clair ni dans le dépôt, affiché une seule fois à la création. Transmis par `Authorization: Bearer` à l'upgrade HTTP, **jamais dans l'URL** (les URL finissent dans les logs). Absent, inconnu ou révoqué : même réponse 401, comme l'ADR 0008. Le token n'ouvre aucune route `/api/v1`, et une clé API n'ouvre pas le WebSocket.
- **Connexion unique** : un seul agent connecté à la fois. Une seconde connexion authentifiée **remplace** la première, qui est fermée avec le code 4001. Raison : après une coupure réseau, l'agent se reconnecte avant que le backend ait détecté l'ancienne connexion morte ; refuser la nouvelle bloquerait l'agent.
- **RG-09 (pas de renvoi automatique)** : `PENDING → PROCESSING` est atomique en base (mise à jour conditionnelle sur le statut), faite **avant l'envoi de la trame `task`**, pas à l'arrivée du `taskAck` : une tâche envoyée mais jamais accusée (coupure) reste `PROCESSING` et n'est donc jamais renvoyée. Une tâche `PROCESSING` n'est jamais retransmise, ni à la reconnexion ni au redémarrage. À la reconnexion, seules les tâches `PENDING` sont envoyées. Le sort d'une tâche `PROCESSING` sans résultat relève de M3 (`UNKNOWN`).
- **RG-10 (contenu)** : `body` ne circule que dans la trame `task`. Il est masqué dans les logs Pino (`redact`) et jamais écrit dans logcat ni dans le journal de l'agent (ADR 0007).
- **Heartbeat** : le backend enregistre l'horodatage du dernier heartbeat ; sans **aucune trame reçue** pendant 3 intervalles, la connexion est fermée (code 4002) et l'agent est considéré hors ligne. À chaque heartbeat, le backend revérifie que le token n'est pas révoqué ; s'il l'est, fermeture avec le code 4003.
- **Bibliothèques** (dépendances justifiées, versions à vérifier dans la documentation officielle au moment de #23 et #27, pas figées ici) :
  - Backend : `@fastify/websocket`, greffon officiel de l'écosystème Fastify (ADR 0006), s'appuie sur `ws`, partage le cycle de vie et l'authentification par hook de l'application.
  - Android : OkHttp (5.4.0, retenue en #27) (client WebSocket, reconnexion pilotée par notre code), dépendance Kotlin mature et largement utilisée.
- **Alternatives écartées** : `ws` seul (il faudrait refaire l'intégration Fastify : upgrade, hooks, arrêt propre) ; Ktor client (chaîne de dépendances plus lourde pour un seul usage) ; Java-WebSocket (moins maintenu, pas de gain) ; HTTP long polling ou SSE (pas de canal montant pour les résultats) ; FCM (service Google, hors périmètre local).

## Conséquences
- Deux dépendances nouvelles, ajoutées seulement en #23 (backend) et #27 (Android), après l'ADR #21 pour les permissions.
- Connexion unique : un second appareil muni du même token évince le premier. Acceptable pour une passerelle personnelle ; plusieurs agents sont hors périmètre.
- Un redémarrage du backend pendant `PROCESSING` laisse la tâche sans résultat : pas de renvoi (RG-09), traitement en M3.
- Pas de chiffrement de transport en M2 : le token et le `body` transitent en clair sur le réseau local. À corriger par WSS avant tout déploiement sur le VPS.
- Pas d'API de révocation : on révoque en base (`UPDATE agent_tokens SET revoked_at = now() WHERE id = …`), la connexion en cours étant fermée au prochain heartbeat (code 4003, au plus 30 s).

## Complément (#24, 2026-11-25) — transmission des tâches
- **Trame `task`** : `taskId` est égal à `messageId` (une demande donne au plus une tâche, aucune colonne ajoutée).
- **Déclencheurs** : connexion de l'agent, nouvelle demande (`POST /api/v1/messages`), heartbeat (filet de sécurité). Une seule boucle d'envoi à la fois, de la plus ancienne demande à la plus récente.
- **Réservation** : une seule requête `UPDATE … WHERE status = 'PENDING'` avec `FOR UPDATE SKIP LOCKED` ; elle ne réserve rien si le token est révoqué ou si la demande a dépassé la rétention (ADR 0007).
- **Connexion perdue ou remplacée entre réservation et envoi** : la demande reste `PROCESSING` et n'est pas renvoyée (RG-09). Elle peut être perdue sans envoi, jamais doublée.
- **`maxPayload`** : reste à 4 Kio ; il ne limite que les trames reçues par le backend.
- **Motifs d'échec** (liste fixe de `reason`, validée à la réception en #25) : `INVALID_NUMBER`, `EMPTY_MESSAGE`, `PERMISSION_DENIED`, `SIM_ABSENT`, `GENERIC_FAILURE`, `RADIO_OFF`, `NULL_PDU`, `NO_SERVICE`, `UNKNOWN` (tout `UNKNOWN_<code>` côté Android). `EXPIRED` est posé par le backend seul, jamais accepté de l'agent. Trois motifs s'y ajoutent depuis #36 (complément ci-dessous).
- **Transition ajoutée** : `PENDING → FAILED`, réservée à l'expiration. #25 ne doit pas l'ouvrir à un `result` de l'agent.

## Complément (#25, 2026-11-25) — résultats
- **Trame invalide** : `taskId` qui n'est pas un UUID, `status` hors liste, ou `FAILED` sans motif de la liste (dont `EXPIRED`). Elle compte parmi les trois avant fermeture 1008. `reason` est ignoré pour `SENT` et `DELIVERED`.
- **Sources acceptées** : `SENT` depuis `PROCESSING` ; `FAILED` depuis `PROCESSING` ou `SENT` ; `DELIVERED` depuis `SENT`. Jamais depuis `PENDING`. L'écriture est une seule requête, conditionnée au statut et à un token non révoqué (sinon 4003) ; elle efface `body`.
- **Répétition** : `SENT` ou `DELIVERED` déjà horodaté, ou `FAILED` avec le même motif, reçoit un `ack` sans écriture. Un résultat refusé ne reçoit pas d'`ack`.
- **Ordre** : les résultats sont enregistrés un par un, dans l'ordre d'arrivée. Au plus 100 en attente par connexion ; l'excédent est ignoré sans `ack`, comme tout résultat d'une connexion remplacée.

## Complément (#27, 2026-11-25) — client Android
- **OkHttp 5.4.0** : la 5.5.1 exige `compileSdk` 37, le projet reste à 36.
- **Perte de connexion** : le backend ne répond pas au heartbeat ; le ping WebSocket d'OkHttp (30 s) détecte une connexion morte.
- **Reconnexion** : délais de 1 s doublés jusqu'à 60 s, remis à 1 s après un intervalle de heartbeat complet.
- **Arrêt sans reconnexion** : 401, 4003 (token révoqué) et 4001 (connexion remplacée, pour éviter que deux agents s'évincent en boucle). L'utilisateur relance depuis l'écran.
- **Token** : saisi dans l'application, gardé dans ses préférences privées (`allowBackup="false"`), sans chiffrement supplémentaire.
- **Trames `task`** : ignorées tant que #28 n'est pas livrée. Une demande transmise à un agent #27 reste `PROCESSING` et n'est jamais renvoyée (RG-09).

## Complément (#28, 2026-11-25) — exécution des tâches sur l'agent
- **Ordre** : `taskAck` dès la réception, puis contrôles (taille, numéro E.164, message, permission, SIM), puis `SmsSender`. Un rejet remonte un `result FAILED` sans appel à `SmsManager`.
- **Déduplication** : par `taskId` normalisé en minuscules, en mémoire, pour la vie du processus. Elle ne survit pas à une mort du processus ; le service est `START_NOT_STICKY` et le backend ne retransmet jamais une tâche `PROCESSING` (RG-09), donc pas de double envoi. Persistance et purge de l'ensemble : M3.
- **Résultats** : chaque statut (`SENT`, `DELIVERED`, `FAILED`) n'est émis qu'une fois par tâche, mis en attente jusqu'à son `ack`, et réémis dans l'ordre à chaque connexion.
- **Plafond de taille** : un `body` de plus de 1 600 caractères (environ 10 segments) est rejeté par l'agent avec le motif `GENERIC_FAILURE`, car le backend ne plafonne pas la taille d'un message. Aucun motif ajouté à la liste.
- **Risques acceptés pour M2, renvoyés à M3** (audit de sécurité de #28) : pas de plafond de débit ni de quota quotidien côté agent (un backend compromis ou un attaquant sur le réseau local, en clair en debug, peut faire envoyer autant de SMS qu'il envoie de tâches à `taskId` distincts) ; pas de liste d'indicatifs autorisés ; `pending` et `emitted` non vidés au changement de backend ; token en préférences privées sans Keystore.
- **Service** : démarré par « Connecter », arrêté avec la connexion (« Déconnecter », refus 401 / 4001 / 4003). La notification de déconnexion de #27 reste distincte de la notification d'état du service.

## Complément (#34, 2026-11-28) — persistance sur l'agent
Remplace les puces « Déduplication » et « Résultats » de #28 pour ce qui touche à la mémoire (ADR 0012).
- **Déduplication** : persistée dans Room, elle survit à la mort du processus. Une tâche déjà connue est seulement ré-accusée (`taskAck`).
- **Résultats** : persistés avec leur `ack`, réémis à chaque connexion dans l'ordre de réception des tâches, `SENT` avant `DELIVERED`.
- **Base en panne** : avant l'appel à `SmsManager`, rien ne part et aucun résultat n'est remonté (le backend passe la demande en `UNKNOWN`). Après l'envoi, le résultat remonte quand même, sans garantie de réémission.
- **Thread** : trames, envois et accusés SMS de l'agent passent par un thread dédié, car Room interdit la base sur le thread principal.
- **Changement de backend** : les résultats sans `ack` survivent désormais au redémarrage ; leur vidage reste à faire en #37.

## Complément (#35, 2026-11-28) — résultat `UNKNOWN`
- **Trames** : `result` et `ack` acceptent `status: "UNKNOWN"`, sans `reason`. L'agent l'émet pour une tâche reçue par un ancien process et restée sans résultat (ADR 0012, ADR 0014). Ne pas confondre avec le motif `UNKNOWN` d'un `FAILED`.
- **Backend** : appliqué depuis `PROCESSING` seulement, `body` effacé. Si la demande est déjà `SENT`, `DELIVERED`, `FAILED` ou `UNKNOWN`, il reçoit un `ack` sans écriture (sinon l'agent le réémettrait sans fin). Depuis `PENDING` : refusé, sans `ack`.
- **Priorité** : un résultat réel remplace `UNKNOWN`, côté agent comme côté backend ; l'agent ne réémet alors plus l'`UNKNOWN`.
- **Ordre de mise à jour** : le backend d'abord. Un ancien backend compte cette trame comme invalide et ferme la connexion après trois (1008).

## Complément (#36, 2026-11-28) — limites propres à l'agent
Ferme les risques « débit », « quota » et « indicatifs » acceptés pour M2 (#28). Plan validé par le propriétaire le 2026-11-28.
- **Motifs ajoutés** à la liste des `reason` de `FAILED` : `PREFIX_NOT_ALLOWED`, `AGENT_DAILY_QUOTA`, `AGENT_RATE_LIMIT`. Le backend les accepte comme les autres ; `AGENT_DAILY_QUOTA` est distinct du refus HTTP `DAILY_LIMIT` du backend.
- **Ordre des contrôles** : déduplication, taille, numéro, message, permission, SIM, puis indicatif, quota, débit. Un refus remonte `FAILED` sans appel à `SmsManager`, sans file d'attente ni renvoi (RG-11, RG-12).
- **Plafonds fixes** : 25 segments par minute et 200 segments par 24 h, en fenêtres glissantes. Un envoi dépassant le plafond restant est refusé en entier. Le plafond par minute reste sous la limite par défaut d'Android 12 (30 SMS par minute dans AOSP `SmsUsageMonitor`, au-delà une confirmation à l'écran ; valeur non vérifiée sur le S10e) et au-dessus des 24 segments d'un texte ordinaire de 1 600 caractères (le maximum accepté). Un texte chargé d'emojis peut dépasser 25 segments (non mesuré) : il est alors toujours refusé.
- **Comptage** : seules les tâches passées à `SENDING` comptent, quel que soit leur résultat. L'instant et le nombre de segments sont écrits dans Room avant l'appel à `SmsManager` ; ils survivent à la mort du processus. Si la base échoue, rien ne part.
- **Indicatifs** : liste de préfixes `+…` saisie sur le téléphone seulement ; aucune trame du backend ne la modifie. **Liste vide : tout est refusé** (choix du propriétaire), y compris juste après la mise à jour.
- **Envoi manuel depuis l'écran** : ni limité ni compté (il compte pour la limite d'Android).
- **Conséquence** : le backend transmet d'un coup les demandes en attente ; au-delà des plafonds elles passent en `FAILED`.
- **Contournements acceptés** : avancer l'horloge du téléphone ou effacer les données de l'application remet les compteurs à zéro ; les envois antérieurs à la mise à jour ne sont pas comptés. À l'inverse, après une horloge reculée, les envois datés du futur comptent encore : les refus durent plus longtemps.
- **Ordre de mise à jour** : le backend d'abord. Un ancien backend compte ces motifs comme des trames invalides et ferme la connexion après trois (1008).

## Complément (#37, 2026-11-30) — token chiffré et changement de backend
Ferme les risques « `pending` / `emitted` » et « token sans Keystore » acceptés pour M2 (#28). Plan validé par le propriétaire le 2026-11-30. Remplace la puce « Token » de #27 et la puce « Changement de backend » de #34.
- **Token** : chiffré en AES-256-GCM par une clé non exportable de l'Android Keystore (alias `agent-token`, sans authentification de l'utilisateur) ; les préférences ne gardent que la valeur chiffrée. Aucune dépendance ajoutée.
- **Migration** : à la première lecture, le token en clair est chiffré puis retiré en une seule écriture. Si le chiffrement échoue, il reste en place pour un nouvel essai (sans limite de durée). Un token nouvellement saisi n'est jamais écrit en clair : si le chiffrement échoue, aucun token n'est conservé. Si le déchiffrement échoue (clé perdue), il faut le ressaisir.
- **Changement de backend** : c'est un changement de l'adresse normalisée. Un nouveau token sur la même adresse et la première saisie n'en sont pas un. L'agent ferme la connexion, détache en base les tâches connues, puis enregistre la nouvelle adresse et se connecte. Si le détachement échoue : ni enregistrement ni connexion.
- **Tâche détachée** (colonne `detached`, Room version 4, migration additive) : aucun de ses résultats ne part (réémission, accusé tardif, `UNKNOWN`). La ligne reste jusqu'à la purge ordinaire : la déduplication (RG-09) et les quotas de #36 sont conservés.
- **Conséquences** : si le même backend change d'adresse (IP du réseau local, `adb reverse`), les résultats non confirmés sont abandonnés et il passe ces demandes en `UNKNOWN` ; revenir à l'ancienne adresse ne les restaure pas. Aucun SMS n'est renvoyé.
- **Limite connue** : le champ token laissé vide réutilise le token enregistré, y compris vers une nouvelle adresse (comportement antérieur).
