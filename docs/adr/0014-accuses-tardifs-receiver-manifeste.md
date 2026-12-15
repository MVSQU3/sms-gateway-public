# ADR 0014 — Accusés tardifs : receiver au manifeste et reprise en `UNKNOWN` (M3, #35)

- **Statut** : Acceptée (plan de #35 validé par le propriétaire le 2026-11-28, choix A et B)
- **Date** : 2026-11-28
- **Remplace** : la décision de l'ADR 0004 sur le receiver dynamique. Le reste de l'ADR 0004 reste valable (un `PendingIntent` par segment, mutabilité, `DELIVERED` optionnel).

## Contexte
Avec un receiver enregistré dynamiquement, un accusé qui arrive après la mort du process est perdu : la règle de l'ADR 0012 (« un `SENT` ou `DELIVERED` tardif est enregistré et remonté ») ne pouvait jamais s'appliquer. De plus, les noms d'action des `PendingIntent` venaient d'un compteur repartant de 1, identique entre le sender de l'interface et celui de l'agent : un accusé pouvait être attribué au mauvais envoi.

## Options envisagées
1. **Receiver déclaré au manifeste, non exporté** : + reçoit les accusés même si le process est mort (le système le relance) / − il faut rattacher l'accusé à l'envoi par les données de l'intent.
2. **Garder le receiver dynamique** : + aucun changement / − tout accusé postérieur à la mort du process est perdu.

## Décision
Option 1. Aucune permission ajoutée.
- `SmsStatusReceiver` (`android:exported="false"`) reçoit tous les accusés ; les `PendingIntent` le visent explicitement.
- **Identité** : chaque envoi a un identifiant aléatoire (UUID) porté par le nom d'action, avec le type d'accusé et le rang du segment. Deux envois ne partagent jamais un `PendingIntent`, même entre deux senders ou après un redémarrage.
- **Envoi vivant** : l'accusé est remis à l'envoi en cours, sur son thread, comme avant.
- **Envoi orphelin** : si l'intent porte un `taskId` (envoi de l'agent), le résultat est enregistré sur la tâche puis remonté à la prochaine connexion. Sans `taskId` (envoi de l'interface), il est ignoré. L'intent ne porte ni numéro ni texte.
- **Orphelin, un segment** : `SENT`, `FAILED`, ou `DELIVERED` (enregistré avec le `SENT` qu'il prouve).
- **Orphelin, plusieurs segments** : seul `FAILED` est retenu. Les segments reçus avant la mort du process ne sont pas persistés : rien ne prouve que tous sont partis ou livrés.
- Un accusé orphelin pour une tâche inconnue, `FAILED` ou `DELIVERED` est ignoré.
- **Reprise** : à la connexion, une tâche `RECEIVED` ou `SENDING` laissée par un ancien process passe `UNKNOWN` et remonte comme tel, sans appel à `SmsManager`. Pour `RECEIVED`, aucun SMS n'est parti (l'état `SENDING` est écrit avant l'appel) ; elle remonte quand même `UNKNOWN` (choix du propriétaire, critère de #35). Cela complète l'ADR 0012, qui ne citait que `SENDING`.

## Conséquences
- Quand aucun accusé n'arrive (perdu, ou `PendingIntent` annulé), la tâche passe `UNKNOWN`.
- Un SMS en plusieurs segments interrompu par la mort du process reste `UNKNOWN` (ou `SENT` s'il l'était déjà), sauf échec signalé.

## Observé sur le S10e (Android 12, 2026-11-28)
- Process arrêté juste après l'appel à `SmsManager` (`am crash`) : le système relance l'application pour le receiver, le résultat (`FAILED`, échec réseau) est enregistré puis remonté à la reconnexion, avec un seul appel au modem.
- **Arrêt forcé** (`am force-stop`) pendant l'envoi : contrairement à l'hypothèse de départ, l'accusé a quand même été remis et a relancé l'application (un essai). Rien ne garantit ce comportement ailleurs ; la reprise `UNKNOWN` reste le filet.
- Redémarrage du téléphone : non vérifié.
- SMS abouti : `SENT` (1 s) puis `DELIVERED` (3 s) reçus par le receiver du manifeste, process vivant.
- Non vérifié : `DELIVERED` arrivant après la mort du process (couvert par les tests unitaires seulement).
