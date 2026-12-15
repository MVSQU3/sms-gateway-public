# PRD — SMS Gateway (M0 : faisabilité + POC Android)

Version : 0.1 · Date : 2026-11-25 · Statut : brouillon

## 1. Problème et objectifs
Prouver qu'une application Kotlin développée par nous peut envoyer un SMS réel via `SmsManager` sur le Samsung Galaxy S10e (Android 12) avec notre méthode d'installation. Le succès conditionne la suite (backend, WebSocket : hors PRD pour l'instant).
Objectifs mesurables : (1) APK installé sur le S10e ; (2) `SEND_SMS` accordée et utilisable ; (3) SMS reçu sur un second téléphone ; (4) statuts interprétés correctement.

## 2. Utilisateurs et rôles
| Rôle | Description | Peut… | Ne peut pas… |
|---|---|---|---|
| Propriétaire | Seul utilisateur, tient le S10e | Saisir numéro/message, envoyer, lire le journal | — (pas de multi-utilisateur) |

## 3. Hors périmètre
**M0** (modifié le 2026-11-25 — voir changement n° 1 : le backend API + PostgreSQL entre en périmètre M1, section 8) : WebSocket, file d'attente côté agent, foreground service (implémentation), tableau de bord, quotas, réception SMS, multi-SIM/multi-téléphone, Google Play, persistance du journal.
**M1** : WebSocket et agent connecté (M2), `GET /gateway/status` et heartbeat (M2), limite quotidienne, reprise et UNKNOWN (M3), déploiement VPS en HTTPS (début de M2), interface web d'administration, réception SMS, multi-SIM/téléphone.
**M2** (modifié le 2026-11-25 — voir changement n° 2) : en local seulement, WebSocket en clair sur le réseau local ; **déploiement VPS en HTTPS/WSS sorti de M2** (fin de M2 si possible, sinon M3). Hors M2 : file robuste, doublons à la reprise, statut `UNKNOWN`, limite quotidienne, persistance Room, reprise après arrêt du téléphone (M3) ; tableau de bord Android et OTP (M4) ; interface web, réception SMS, multi-SIM/téléphone.
**M3** (ajouté le 2026-11-25 — voir changement n° 3) : fiabilité de l'agent et du backend, §10. **Déploiement VPS HTTPS/WSS sorti de M3 vers M3b** (US-28), conditionné au VPS et au domaine du propriétaire. Hors M3 : tableau de bord Android et OTP (M4) ; interface web, réception SMS, multi-SIM/téléphone ; retry automatique d'un SMS (jamais, RG-11).

## 4. User stories

### US-01 — Audit de l'environnement et de l'appareil · Must
En tant que propriétaire, je veux un état factuel de l'environnement afin de savoir si le test est possible.

**Critères d'acceptation**
- [ ] Étant donné le S10e branché en USB avec débogage activé, quand `adb devices` est lancé, alors l'appareil apparaît « device » (pas « unauthorized »).
- [ ] `adb shell getprop ro.build.version.release` renvoie 12 et `…sdk` renvoie 31 ou 32.
- [ ] Les versions d'Android Studio, JDK, SDK et platform-tools sont consignées dans le rapport.
- [ ] Cas d'erreur : appareil absent ou « unauthorized » → la procédure de correction est écrite et le POC ne démarre pas.

### US-02 — Conditions d'obtention de SEND_SMS · Must
En tant que propriétaire, je veux savoir précisément comment `SEND_SMS` s'obtient sous Android 12 pour une installation ADB afin d'éviter une impasse.

**Critères d'acceptation**
- [ ] Les trois références officielles (`docs/references.md`) sont lues et citées dans le rapport.
- [ ] Le comportement réel est mesuré sur le S10e : permission demandable ou non, accordée ou non, après `adb install`.
- [ ] Les restrictions propres à Samsung One UI observées sont notées.
- [ ] Cas d'erreur (RG-02) : permission inutilisable → arrêt, rapport des blocages et voies officielles, décision laissée au propriétaire. Aucun contournement.

### US-03 — Envoyer un SMS simple depuis l'application · Must
En tant que propriétaire, je veux saisir un numéro et un message et envoyer afin de prouver que la SIM transmet.

**Critères d'acceptation**
- [ ] Étant donné permission accordée et SIM prête, quand j'envoie `+225…` + « test », alors le SMS arrive sur le second téléphone.
- [ ] Numéro hors E.164 strict (RG-01) → rejeté avant tout appel `SmsManager`, avec message d'erreur.
- [ ] Message vide → rejeté.
- [ ] Cas limite : message de 160 caractères GSM-7 = 1 segment ; 161 = multipart (voir US-04).

### US-04 — SMS multipart · Must
**Critères d'acceptation**
- [ ] Un message > 160 caractères (ou > 70 en Unicode) est envoyé via `divideMessage` / `sendMultipartTextMessage` et reçu en un seul message complet.
- [ ] Le résultat est agrégé sur tous les segments : un segment en échec → statut d'échec global avec motif.

### US-05 — Statuts d'envoi honnêtes · Must
**Critères d'acceptation**
- [ ] Quatre états distincts affichés : demande déclenchée · SENT (accepté par le réseau depuis le téléphone) · FAILED (avec motif) · DELIVERED (accusé reçu).
- [ ] SENT n'est jamais libellé « reçu par le destinataire ».
- [ ] Étant donné absence de SIM, mode avion, absence de réseau, ou erreur modem, alors l'état FAILED indique le motif correspondant (codes `RESULT_ERROR_*`).
- [ ] Cas limite : accusé de livraison jamais reçu → l'état reste SENT, sans erreur.

### US-06 — Indicateurs permission et SIM · Should
**Critères d'acceptation**
- [ ] L'écran affiche au démarrage : permission SMS (accordée / refusée / indisponible) et état SIM (prête / absente / autre).
- [ ] Permission refusée ou indisponible → bouton d'envoi désactivé et instructions affichées.

### US-07 — Journal des dernières opérations · Should
**Critères d'acceptation**
- [ ] Chaque envoi ajoute une ligne : numéro, date/heure, aperçu masqué, résultat, motif d'échec.
- [ ] Les chiffres du message sont masqués dans l'aperçu et dans logcat (RG-03).
- [ ] Le journal est en mémoire : vidé à la fermeture de l'application.

### US-08 — Rapport de faisabilité · Must
**Critères d'acceptation**
- [ ] (note de pilotage non publiée) contient : possibilités de l'appareil, permissions, restrictions, méthode d'installation retenue, blocages, recommandation go / no-go.
- [ ] Les commandes d'installation et de test sont documentées.

## 5. Règles métier
- RG-01 : numéro accepté uniquement au format E.164 strict (`+` suivi de 8 à 15 chiffres, premier chiffre non nul).
- RG-02 : aucun contournement des mécanismes de sécurité Android ; blocage de `SEND_SMS` = stop + rapport, décision du propriétaire.
- RG-03 : aucun contenu de message/OTP en clair dans le journal ni dans logcat.
- RG-04 : SENT ≠ livré ; seul DELIVERED prouve la réception et il est optionnel (dépend de l'opérateur).
- RG-05 : aucun backend n'est développé tant que le critère de succès n°3 n'est pas validé. **Levée le 2026-11-25** (critère validé, go du propriétaire) — voir changement n° 1.
- RG-06 (M1) : le backend n'envoie jamais de SMS lui-même ; il enregistre la demande et la met en file pour l'agent Android (cahier 5.1).
- RG-07 (M1) : aucun contenu de message ni OTP en clair dans les logs du backend ; le stockage du contenu en base est fixé par l'ADR 0007 (clair en base, purgé à la fin de l'envoi, jamais dans les logs).
- RG-08 (M1) : une même clé d'idempotence ne crée jamais deux demandes.
- RG-09 (M2) : une reconnexion du WebSocket ne renvoie jamais une tâche déjà transmise à l'agent ; une tâche `PROCESSING` n'est pas retransmise automatiquement (résultat ambigu : traité en M3 par `UNKNOWN`, cahier §7.1 et §7.3).
- RG-10 (M2) : le texte d'un message ne quitte la base que par le WebSocket authentifié de l'agent ; il n'apparaît dans aucun log, ni côté backend ni côté Android (RG-03, RG-07). Le trafic en clair du M2 local ne sort pas du réseau local.

- RG-11 (M3) : un SMS n'est jamais renvoyé automatiquement, ni après un échec, ni à la reconnexion, ni après la mort du process. Un résultat ambigu devient `UNKNOWN` et seul le propriétaire décide d'une nouvelle demande (cahier §7.1, §7.3, §7.4).
- RG-12 (M3) : les limites (quotidienne, débit, indicatifs autorisés) sont appliquées côté backend et côté agent ; une tâche refusée par limite passe en `FAILED` avec un motif, jamais en attente silencieuse.

## 6. Exigences non fonctionnelles
- Kotlin, interface en français, vues XML classiques (ADR 0001), cible S10e Android 12 (API 31).
- Aucune dépendance inutile ; pas de permission autre que `SEND_SMS` (et lecture d'état téléphone si indispensable à l'état SIM, à justifier).
- Un test réel sur l'appareil est obligatoire : une compilation réussie ne prouve rien.
- Aucun secret ni numéro réel dans le dépôt.

## 7. Questions ouvertes
- Un accord de la SIM/opérateur sur les SMS vers l'étranger est-il nécessaire pour le second téléphone ? (à voir au test)
- `READ_PHONE_STATE` est-elle nécessaire pour l'état SIM, ou `TelephonyManager.simState` suffit-il ? (à trancher à l'architecture)
- (M1) ~~Contenu des messages : clair, chiffré ou purgé ? Rétention ?~~ **Tranché (ADR 0007)** : clair en base, purgé à la fin de l'envoi, rétention maximale 24 h, pas de chiffrement applicatif en M1.
- (M1) Forme exacte du déclencheur du spike #10 (broadcast `adb`, alarme) et besoin d'une permission pour un service au premier plan (ADR avant toute permission).

## 8. M1 — API REST + PostgreSQL (ajouté le 2026-11-25 — changement n° 1)
Objectif : une application cliente enregistre une demande d'envoi par l'API et la consulte ; rien n'est encore transmis au téléphone (M2). Local uniquement. Détail des issues : (note de pilotage non publiée) (#10 à #19).

### US-09 — Enregistrer une demande d'envoi · Must
**Critères d'acceptation**
- [ ] `POST /api/v1/messages` avec `to` E.164 valide et `message` non vide → HTTP 202, `messageId` (uuid), statut `PENDING`.
- [ ] `to` hors E.164 strict (RG-01) ou message vide → HTTP 400, rien en base.
- [ ] Même clé d'idempotence rejouée → même `messageId`, une seule ligne (RG-08).
- [ ] Le texte du message n'apparaît dans aucun log du backend (RG-07).

### US-10 — Consulter une demande et l'historique · Must
**Critères d'acceptation**
- [ ] `GET /api/v1/messages/:id` → 200 avec l'état, 404 si inconnu.
- [ ] `GET /api/v1/messages` pagine et filtre par statut et par période.

### US-11 — API protégée · Must
**Critères d'acceptation**
- [ ] Sans clé API ou avec une clé révoquée → 401. Clés stockées hachées, jamais dans le dépôt.
- [ ] Au-delà de la limite de débit → 429.

### US-12 — Fiabilité hors premier plan (spike) · Must
**Critères d'acceptation**
- [ ] Envoi réel sur le S10e écran éteint et application en arrière-plan, résultat consigné (réussi ou non, avec les conditions).
- [ ] ADR rédigé avec la conclusion et, le cas échéant, la permission requise. L'implémentation reste en M3.

### US-13 — Documentation et preuve · Should
**Critères d'acceptation**
- [ ] Doc OpenAPI à jour ; scénario de bout en bout joué par curl et consigné dans le rapport M1.

## 9. M2 — Agent connecté en WebSocket (ajouté le 2026-11-25 — changement n° 2)
Objectif : une demande `PENDING` créée par l'API est transmise au S10e par WebSocket, envoyée par `SmsManager`, et son résultat remonte au backend. Local uniquement (WebSocket en clair sur le réseau local, à consigner dans l'ADR de #21). Détail des issues : (note de pilotage non publiée) (#20 à #29).

### US-14 — Agent authentifié · Must
**Critères d'acceptation**
- [ ] Connexion WebSocket sans token ou avec un token révoqué → refusée (401), aucune tâche transmise.
- [ ] Tokens agent distincts des clés API, stockés hachés, jamais dans le dépôt.
- [ ] Une seule connexion agent active : une seconde connexion remplace la première, ou est refusée (décision dans l'ADR #20).

### US-15 — Recevoir et exécuter une tâche · Must
**Critères d'acceptation**
- [ ] Une demande `PENDING` est transmise à l'agent connecté : statut `PROCESSING`, `body` envoyé sur le WebSocket seulement.
- [ ] Agent déconnecté : la demande reste `PENDING` et part à la connexion suivante.
- [ ] L'agent n'envoie qu'après validation E.164 et message non vide (RG-01), via `SmsSender`.
- [ ] Reconnexion : aucune tâche déjà transmise n'est renvoyée (RG-09).

### US-16 — Remonter le résultat · Must
**Critères d'acceptation**
- [ ] SENT, FAILED (avec motif) et DELIVERED remontent au backend et mettent à jour `GET /api/v1/messages/:id`.
- [ ] Transitions illégales (ex. DELIVERED avant SENT) rejetées par le domaine ; DELIVERED absent laisse le statut à SENT (RG-04).
- [ ] Aucun renvoi automatique d'un SMS en cas d'échec ou de résultat manquant.

### US-17 — État de la passerelle · Must
**Critères d'acceptation**
- [ ] `GET /api/v1/gateway/status` renvoie `connected` et `lastHeartbeat`, protégé par clé API.
- [ ] Pas de heartbeat au-delà du délai configuré → `connected: false`.
- [ ] `dailySent` et `dailyLimit` absents (limite quotidienne : M3). *Modifiée le 2026-11-25 — voir changement n° 3 : ils sont ajoutés par US-23.*

### US-18 — Connexion résiliente · Should
**Critères d'acceptation**
- [ ] Reconnexion automatique avec backoff exponentiel borné après perte de connexion.
- [ ] Heartbeat périodique ; perte détectée et notification visible quand la passerelle est déconnectée.

### US-19 — Fonctionnement hors premier plan · Must
**Critères d'acceptation**
- [ ] Un foreground service, démarré et arrêté explicitement par l'utilisateur, maintient la connexion écran éteint.
- [ ] Les permissions ajoutées (`INTERNET`, `FOREGROUND_SERVICE` et son type) sont justifiées par ADR **avant** le code (#21).
- [ ] Un envoi déclenché par le réseau, écran éteint, aboutit (preuve sur le S10e).

### US-20 — Preuve de bout en bout · Must
**Critères d'acceptation**
- [ ] `curl POST /api/v1/messages` → SMS reçu sur le second téléphone → `DELIVERED` visible par `GET`, consigné dans (note de pilotage non publiée).
- [ ] OpenAPI et documentation du protocole WebSocket à jour ; tests, lint et build verts (backend et Android).

## 10. M3 — Fiabilité (ajouté le 2026-11-25 — changement n° 3)
Objectif : l'agent et le backend survivent aux coupures (process tué, redémarrage, veille profonde) sans jamais envoyer un SMS en double ; les limites d'envoi sont appliquées. Détail des issues : (note de pilotage non publiée) (#30 à #41). Ordre imposé : ADR #30 (dépendance Room) et #31 (permission de démarrage) avant tout code qui ajoute une dépendance ou une permission.

### US-21 — Résultat ambigu : statut UNKNOWN · Must
**Critères d'acceptation**
- [ ] Statut `UNKNOWN` (migration additive) : une demande `PROCESSING` sans résultat après un délai configurable passe en `UNKNOWN`, sans retransmission (RG-09, RG-11).
- [ ] Après mort du process Android, une tâche reçue sans résultat connu est remontée en `UNKNOWN`, jamais renvoyée à `SmsManager`.
- [ ] `UNKNOWN` est visible par `GET /api/v1/messages/:id` ; son `body` est purgé comme pour les statuts finals (ADR 0007).

### US-22 — Persistance locale et déduplication · Must
**Critères d'acceptation**
- [ ] Room mémorise chaque tâche reçue, son état et son résultat ; la déduplication par `taskId` survit à la mort du process.
- [ ] Les résultats sans `ack` sont réémis à la reconnexion, dans l'ordre (`SENT` avant `DELIVERED`).
- [ ] Aucun contenu de message ni OTP en clair en base locale au-delà de l'envoi, ni dans logcat (RG-03).

### US-23 — Limite quotidienne · Must
**Critères d'acceptation**
- [ ] `dailyLimit` configurable côté backend ; au-delà, la demande est refusée ou passe en `FAILED` (`DAILY_LIMIT`), jamais mise en attente silencieuse (RG-12).
- [ ] `GET /api/v1/gateway/status` renvoie `dailySent` et `dailyLimit`.

### US-24 — Débit et plafonds côté agent · Must
**Critères d'acceptation**
- [ ] L'agent applique un plafond de débit et un quota quotidien propres, indépendants du backend (risque accepté de l'ADR 0009).
- [ ] Liste d'indicatifs autorisés configurable ; un numéro hors liste est refusé avant `SmsManager` (`FAILED`, motif).

### US-25 — Durcissements de l'agent · Should
**Critères d'acceptation**
- [ ] `pending` et `emitted` vidés au changement de backend.
- [ ] Token agent stocké via Android Keystore (pas de dépendance ajoutée).

### US-26 — Démarrage et veille · Must
**Critères d'acceptation**
- [x] Permission de démarrage au boot justifiée par ADR **avant** le code (#31) ; le service reprend uniquement si l'utilisateur l'avait activé.
- [ ] Restrictions de démarrage depuis l'arrière-plan et économie de batterie One UI traitées et documentées.
- [ ] Preuve sur le S10e : envoi déclenché par le réseau après une longue veille (Doze, nuit), SMS réel reçu.

### US-27 — Preuve et rapport M3 · Must
**Critères d'acceptation**
- [ ] Scénarios consignés dans un rapport de test (non publié) : process tué entre envoi et accusé (→ `UNKNOWN`, aucun doublon), limite atteinte, redémarrage du téléphone.
- [ ] OpenAPI et protocole à jour ; tests, lint et build verts (backend et Android).

### US-28 — Déploiement VPS HTTPS/WSS · Should · **M3b**
**Critères d'acceptation**
- [ ] Backend sur un VPS derrière HTTPS ; agent en WSS ; cleartext retiré du build release (ADR 0010, 0011).
- [ ] Conditionné au VPS et au domaine du propriétaire ; ne bloque pas la fin de M3.
