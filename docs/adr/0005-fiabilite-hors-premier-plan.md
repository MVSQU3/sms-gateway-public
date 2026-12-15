# ADR 0005 — Fiabilité de l'envoi hors premier plan (spike #10)

- **Statut** : Acceptée (conclusion du spike ; implémentation reportée à M3)
- **Date** : 2026-11-25

## Contexte
M2 fera envoyer des SMS à l'agent sans écran ni activité visible. Il faut savoir si `SmsManager` envoie, et si SENT / DELIVERED remontent, application en arrière-plan, écran éteint ou Doze forcé. Détail des essais : (note de pilotage non publiée).

## Décision
- **Aucune permission supplémentaire n'est nécessaire** pour envoyer hors premier plan : `SEND_SMS` seule a suffi dans tous les scénarios joués (A, B, C). Aucune permission ajoutée par ce spike ; le manifeste `main` est inchangé.
- Le déclencheur `adb` (`AdbSendReceiver`) reste **dans le source set `debug` uniquement**, jamais dans la version release. **Remplacé le 2026-11-30** : receiver supprimé (voir l'amendement).
- L'implémentation de fiabilité (foreground service, file, reprise) reste en M3.

## Limites constatées ou à traiter
- **Process et accusé** : dans le spike, la fenêtre d'attente de l'accusé est de 8 s (`AdbSendReceiver`). Tant que le process vit, le receiver dynamique (ADR 0004) reçoit SENT puis DELIVERED (1 à 2 s en test). Un process tué entre l'envoi et l'accusé perdrait l'accusé : à traiter avec la persistance (M3), toujours sans renvoi automatique.
- **Doze forcé** (`dumpsys deviceidle force-idle`, état « deep idle ») : l'envoi a abouti. Un Doze naturel prolongé, la mise en veille d'application One UI et l'économie de batterie « Applications en veille » n'ont **pas** été testés.
- **Déclencheur réel** : `adb am broadcast` n'est pas le déclencheur de M2 (WebSocket). Il démarre même un package arrêté de force (scénario D) ; un trafic réseau ne le pourrait pas. Le maintien d'une connexion WebSocket hors premier plan exige un foreground service, donc des permissions `FOREGROUND_SERVICE` et son type : décidées par l'ADR 0010 (M2, #21), ajoutées en #28.
- Scénario E (process tué en arrière-plan) : **non concluant** (même PID qu'avant l'`am kill`).
- Non vérifié contre la doc officielle : le comportement exact d'Android 12 / One UI 4.1 sur les receivers en arrière-plan ; la preuve est le test réel sur le S10e.

## Conséquences
- M1 peut avancer : rien n'est envoyé par le backend, et le chemin d'envoi hors premier plan n'est pas bloquant.
- M3 devra tester un envoi déclenché par le réseau, de longue durée, avec la mise en veille One UI.

## Amendement du 2026-11-30 — suppression du déclencheur `adb`
- **Constat** : `AdbSendReceiver` était `exported="true"` sans permission. Dans un build debug (celui du S10e), toute application installée pouvait lui faire envoyer un SMS, sans les contrôles de l'agent.
- **Décision** : le receiver est **supprimé**, avec `SpikeReport` qui ne servait qu'à lui. Le spike est clos ; l'envoi se teste depuis l'écran ou par l'agent.
- **Écarté** : le garder derrière une permission détenue par le shell. Il resterait un chemin d'envoi sans les contrôles de l'agent, pour un outil devenu inutile.
- **Règle** : le manifeste `debug` n'exporte aucun composant (`DebugManifestTest`). Un futur outil de debug qui devrait l'être passe par un ADR.
- **Effet** : un APK debug antérieur reste vulnérable tant qu'il n'est pas remplacé (`adb install -r`).

- **Preuve sur le S10e, sans SMS** : après `adb install -r` de l'APK corrigé, `adb shell dumpsys package com.smsgateway` ne mentionne plus `AdbSendReceiver` ni `com.smsgateway.debug.SEND`. Relevé le 2026-11-30 avant installation : les deux y figurent encore (APK du 2026-11-28). Après installation : **à faire**.
