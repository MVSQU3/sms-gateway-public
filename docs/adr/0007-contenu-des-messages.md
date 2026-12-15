# ADR 0007 — Contenu des messages : stockage, purge, logs (M1)

- **Statut** : Acceptée (plan validé par le propriétaire le 2026-11-25)
- **Date** : 2026-11-25

## Contexte
Les messages contiennent souvent des OTP. RG-07 interdit tout contenu en clair dans les logs du backend. Le texte doit pourtant rester lisible en base jusqu'à ce que l'agent Android le récupère (M2), puisque le backend ne l'envoie pas lui-même (RG-06).

## Décision
- **Stockage** : le texte est stocké en clair dans la colonne `body` (nullable) de PostgreSQL.
- **Purge à la fin de l'envoi** : dès que le statut devient SENT, DELIVERED ou FAILED, `body` est mis à `NULL`. Le numéro, le statut, les dates et le motif d'échec sont conservés.
- **Rétention maximale** : une demande jamais prise en charge voit son `body` purgé après 24 h (valeur configurable). M1 documente la règle et prévoit la colonne ; la purge automatique est implémentée avec l'agent (M2/M3). **En M1, une ligne PENDING garde donc son texte en clair sans limite de durée** : accepté, car la base est locale et aucun statut SENT/DELIVERED/FAILED n'existe avant l'agent.
- **Pas de chiffrement applicatif en M1** : la base est locale et le texte vit peu de temps ; gérer des clés ajouterait de la complexité pour un gain faible. À réexaminer, par un nouvel ADR, avant toute exposition hors de la machine locale.
- **Logs** : jamais de `body`, jamais de numéro complet (masqué, par exemple `+33******12` : indicatif et deux derniers chiffres). Pino avec `redact` sur ces champs ; le corps des requêtes n'est pas journalisé. Les réponses d'erreur ne renvoient pas le texte reçu.
- **Réponses de l'API** : `GET` ne renvoie jamais `body` après la purge ; avant la purge, le texte n'est pas renvoyé non plus (le client le connaît déjà).

## Conséquences
- Le schéma (#13) comporte `body` nullable et une date de création servant à la rétention.
- Les tests de #15 vérifient qu'aucun log ne contient le texte envoyé.
- L'idempotence (RG-08) ne compare pas le texte purgé : la clé seule identifie la demande. Point à trancher en #15 : rejeter par 409 une clé rejouée avec un `to` différent, et fixer si l'unicité est globale ou par clé API.

## Complément (#13, 2026-11-25)
L'unicité de l'idempotence est **par clé API** : contrainte `UNIQUE (api_key_id, idempotency_key)`, `api_key_id` NOT NULL. Reste à trancher en #15 : 409 si une clé est rejouée avec un `to` différent.

## Complément (#15, 2026-11-25)
- **Idempotence** : une clé rejouée avec le même `to` renvoie 202 et le même `messageId` ; avec un `to` différent, 409. Le texte n'est pas comparé (il peut être purgé). Clé transmise par l'en-tête `Idempotency-Key` (1 à 255 caractères).
- **Avant #18, pas d'authentification** (remplacé par l'ADR 0008, #18 : `resolveApiKeyId` n'existe plus) : toutes les requêtes sont rattachées à une clé API « locale » (`label = bootstrap-local`, créée à la demande par `resolveApiKeyId`). La route est donc ouverte jusqu'à #18, qui remplace cette fonction ; le serveur écoute sur 127.0.0.1 par défaut.
- **Logs** : seuls `messageId`, numéro masqué (`+33******78`) et code d'erreur sont journalisés ; le message d'une erreur de parsing (qui peut citer le corps) n'est jamais écrit ni renvoyé.

## Complément (#24, 2026-11-25) — purge à 24 h
Une demande `PENDING` plus vieille que `BODY_RETENTION_MS` (défaut 24 h) passe `FAILED` avec le motif `EXPIRED` et son `body` est mis à `NULL`. La purge tourne dès que le serveur écoute, puis chaque minute ; une demande expirée n'est jamais transmise, même avant le passage de la purge.
**Limite connue (M3)** : une demande restée `PROCESSING` sans résultat garde son `body` en base ; à traiter avec le statut `UNKNOWN`.
