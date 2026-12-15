# ADR 0012 — Persistance Room et politique `UNKNOWN` / reprise (M3, #30)

- **Statut** : Acceptée (plan de #30 validé par le propriétaire le 2026-11-25 : gabarit S, résultats tardifs acceptés, délai de 10 minutes). Aucune dépendance n'est ajoutée par cet ADR ; Room est ajoutée par #34.
- **Date** : 2026-11-25

## Contexte
Aujourd'hui, l'agent Android ne garde rien sur disque (journal en mémoire) et le backend laisse une demande `PROCESSING` indéfiniment si le résultat n'arrive pas (ADR 0007, limite connue). Si le process Android meurt entre l'appel à `SmsManager` et l'accusé au serveur, on ne sait pas si le SMS est parti (ADR 0005). Le cahier §7.1 et §7.3 exige un statut `UNKNOWN`, une persistance locale et une politique explicite des résultats ambigus, sans promettre l'« exactement une fois ».

## Décision

### 1. Room (agent Android)
- **Dépendance** : `androidx.room` (runtime + ktx + compilateur), ajoutée par #34 seulement, version figée à ce moment-là. Dépendance justifiée par le cahier §7.2 et validée par le propriétaire (plan de #30, 2026-11-25).
- **Alternative écartée** : `SharedPreferences` ou fichier JSON. Pas d'écritures atomiques par ligne, pas de requêtes ordonnées (réémission de `SENT` avant `DELIVERED`), risque de corruption à la mort du process.
- **Contenu persisté** (une ligne par tâche) : `taskId` (clé primaire), `messageId`, numéro **masqué**, état (`RECEIVED`, `SENDING`, `SENT`, `DELIVERED`, `FAILED`, `UNKNOWN`), motif, horodatages, et pour chaque résultat s'il a reçu son `ack`.
- **Jamais le texte du message** : `body` reste en mémoire, uniquement le temps de l'appel à `SmsManager`. Il n'est jamais écrit dans Room ni dans les logs (RG-03, RG-10, ADR 0007). Conséquence assumée : après la mort du process, le texte est perdu, donc un renvoi est techniquement impossible, ce qui sert RG-11.
- **Ordre d'écriture** : la ligne passe à `SENDING` (écriture synchrone) **avant** l'appel à `SmsManager`. Au redémarrage, `SENDING` sans résultat connu = résultat ambigu.
- **Déduplication** : une tâche dont le `taskId` existe déjà n'est jamais retraitée, quel que soit son état ; elle est seulement ré-accusée (`taskAck`).
- **Purge** : les lignes terminales (`DELIVERED`, `FAILED`, `UNKNOWN` sans résultat en attente d'`ack`) sont supprimées après 7 jours (valeur par défaut, ajustable en #34). Les lignes avec un résultat sans `ack` ne sont jamais purgées.

### 2. Politique des résultats ambigus
- **Statut `UNKNOWN`** (backend, #32) : une demande `PROCESSING` sans résultat après **10 minutes** (variable `UNKNOWN_AFTER_MS`, défaut 600 000) passe en `UNKNOWN`. Un SMS normal est `SENT` en 1 à 2 s ((note de pilotage non publiée)), 10 minutes laissent une marge large aux coupures réseau.
- **Transitions** : `PROCESSING → UNKNOWN`. `UNKNOWN` n'est **pas terminal** pour les résultats : un `SENT`, `DELIVERED` ou `FAILED` arrivant après `UNKNOWN` est **accepté** et remplace le statut (un accusé réel vaut mieux qu'un doute). `UNKNOWN → PENDING` et `UNKNOWN → PROCESSING` sont interdites.
- **Côté agent** : au redémarrage, une ligne `SENDING` sans résultat connu est remontée en `UNKNOWN` et **jamais renvoyée à `SmsManager`**. Si un `SENT` ou `DELIVERED` arrive ensuite (receiver, PendingIntent), il est enregistré et remonté normalement.
- **`body`** : mis à `NULL` en passant en `UNKNOWN`, comme pour les statuts finals (complète ADR 0007).
- **Distinction** : le motif `UNKNOWN` de la liste des `reason` (ADR 0009, erreur Android non classée) est un motif de `FAILED`, sans lien avec le **statut** `UNKNOWN`.
- **Aucune retransmission** (RG-09, RG-11) : ni à la reconnexion, ni après la mort du process, ni par le backend. Seul le propriétaire décide d'une nouvelle demande, avec une nouvelle clé d'idempotence.
- **Réémission** : les résultats sans `ack` sont réémis à la reconnexion, dans l'ordre (`SENT` avant `DELIVERED`) (#34, #35). Ce sont des résultats, jamais des SMS.
- **Pas de garantie « exactement une fois »** : le système garantit « au plus une fois » pour l'envoi, et un résultat ambigu est signalé, pas masqué.

## Mise en œuvre (#34, 2026-11-28)
- Room 2.8.5 (runtime et compilateur, KSP 2.3.14). **`room-ktx` n'est pas ajouté** : les accès sont synchrones, sans coroutines.
- Numéro masqué : seuls les 2 derniers chiffres restent ; une valeur hors E.164 est entièrement masquée. Un `messageId` qui n'est pas un UUID est enregistré vide.
- Schéma exporté dans `app/schemas/` ; aucune migration destructive autorisée.
- Purge à chaque connexion de l'agent. Une ligne `SENT` sans `DELIVERED` n'est pas terminale : elle n'est pas purgée.
- La reprise `SENDING → UNKNOWN` reste à faire (#35).

## Mise en œuvre (#35, 2026-11-28)
- Reprise à chaque connexion : les tâches `RECEIVED` ou `SENDING` que le process courant n'a pas lui-même reçues passent `UNKNOWN` ; un envoi en cours n'est jamais marqué. `RECEIVED` est inclus (choix du propriétaire).
- Schéma Room version 2, migration additive (`unknownAt`, `unknownAcked`).
- Accusés tardifs : receiver au manifeste, voir l'ADR 0014.

## Mise en œuvre (#36, 2026-11-28)
- Schéma Room version 3, migration additive (`sendingAt`, `segments`) : compteurs des limites de l'agent (ADR 0009, complément #36). La purge à 7 jours dépasse la plus longue fenêtre (24 h).

## Conséquences
- #32 : migration additive du statut `UNKNOWN`, balayage des `PROCESSING` expirés, résultats tardifs, OpenAPI.
- #34 : Room, déduplication et file des résultats ; #35 : reprise après mort du process.
- #31 décide du démarrage au boot ; après un reboot, la même politique s'applique (`SENDING` → `UNKNOWN`).
- Risque accepté : un SMS réellement parti peut rester `UNKNOWN` si l'accusé est perdu ; le propriétaire vérifie hors bande.
- Rien n'est ajouté au build ni au manifeste par #30.
