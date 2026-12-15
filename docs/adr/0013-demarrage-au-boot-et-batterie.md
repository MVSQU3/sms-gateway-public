# ADR 0013 — Démarrage au boot et exemption d'optimisation de batterie (M3, #31)

- **Statut** : Acceptée (plan de #31 validé par le propriétaire le 2026-11-25 : gabarit S, dialogue direct pour la batterie). Aucune permission n'est ajoutée au manifeste par cet ADR ; #38 les ajoute.
- **Date** : 2026-11-25

## Contexte
Le service de premier plan (ADR 0010) est démarré depuis l'activité visible. Après un redémarrage du S10e, l'agent reste donc éteint, et l'utilisateur doit rouvrir l'application. US-26 exige que l'agent revienne seul, et qu'un envoi déclenché par le réseau aboutisse après une longue veille. Règle du projet : pas de nouvelle permission sans ADR, aucun contournement des sécurités Android (RG-02). Cible : `targetSdk` 36, `minSdk` 31 (appareil : Android 12).

## Décision

### 1. Reprise au démarrage
- **Permission `RECEIVE_BOOT_COMPLETED`**, ajoutée par #38, avec un récepteur déclaré dans le manifeste pour `ACTION_BOOT_COMPLETED`. Son niveau de protection n'a pas pu être relu dans la doc officielle : **à vérifier à #38** (permission normale attendue, donc sans dialogue).
- **Reprise seulement si l'utilisateur l'avait activé** : un drapeau persistant « agent activé » est écrit quand l'utilisateur démarre l'agent et effacé quand il l'arrête. Le récepteur ne fait rien si le drapeau est absent. Aucun démarrage automatique à l'installation.
- **Restrictions Android** (doc « Restrictions on starting a foreground service from the background ») :
  - depuis Android 12, un service de premier plan ne peut pas être lancé depuis l'arrière-plan, sauf exemption ; la réception de `ACTION_BOOT_COMPLETED`, `ACTION_LOCKED_BOOT_COMPLETED` ou `ACTION_MY_PACKAGE_REPLACED` en est une ;
  - depuis Android 15, un récepteur `BOOT_COMPLETED` ne peut pas lancer certains types : `dataSync`, `camera`, `mediaPlayback`, `phoneCall`, `mediaProjection`, `microphone`. **`specialUse` (ADR 0010) n'est pas dans la liste.** Le choix du type reste donc valable.
- **Échec de démarrage** : `ForegroundServiceStartNotAllowedException` est attrapée, l'échec est consigné (sans contenu de message) et signalé à l'utilisateur à la prochaine ouverture. Aucun contournement (RG-02).
- **Après un reboot**, la politique de l'ADR 0012 s'applique : une ligne `SENDING` sans résultat devient `UNKNOWN`, jamais renvoyée (RG-09, RG-11).
- **Limite non documentée** : les pages lues ne disent pas si `BOOT_COMPLETED` est reçu après un « Forcer l'arrêt » par l'utilisateur. On suppose que non ; **à prouver sur le S10e (#38)**.
- **Alternative écartée** : démarrage manuel seulement. Ne tient pas US-26.

### 2. Batterie et Doze
- **Constat** (doc « Doze et App Standby ») : un service de premier plan évite que l'app soit jugée inactive pour App Standby, mais la doc ne dit pas qu'il l'exempte de Doze. En Doze, l'accès réseau est suspendu, les wakelocks sont ignorés, les alarmes standard sont différées et `JobScheduler` ne s'exécute pas. Une WebSocket peut donc être coupée en veille profonde (ADR 0005 n'a prouvé que le Doze forcé, pas une nuit entière).
- **Décision** : demander l'exemption d'optimisation de batterie. L'app déclare **`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`** (ajoutée par la tâche de #38) et ouvre le **dialogue direct** `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, après avoir lu `PowerManager.isIgnoringBatteryOptimizations()`. Une app sur cette liste peut utiliser le réseau et tenir des wakelocks partiels pendant Doze ; ses alarmes standard ne se déclenchent toujours pas.
- **Déclenchement** : sur action de l'utilisateur (bouton dans l'écran principal), jamais au lancement. L'état (exemptée ou non) est affiché ; un refus n'empêche pas l'agent de fonctionner.
- **Alternative écartée** : `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS`, sans permission, qui ouvre seulement la liste des apps. Plus de gestes pour l'utilisateur ; elle reste le repli si le dialogue direct est refusé ou absent.
- **Google Play** : ses règles interdisent de demander cette exemption sauf si la fonction cœur est affectée. Le dépôt n'est pas publié sur Play (comme dans l'ADR 0010) ; si l'app l'était, il faudrait justifier l'usage.
- **One UI** : la procédure est à consigner à #39 après essai sur le S10e (réglages de batterie et d'« applications en veille », option « jamais en veille »). **Non vérifié** dans la doc officielle : rien n'est affirmé ici sur les noms exacts des menus.

## Conséquences
- Deux permissions à ajouter par #38 : `RECEIVE_BOOT_COMPLETED` et `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`. Cette PR modifie les permissions du manifeste : confirmation du propriétaire avant fusion.
- Preuves S10e à produire : redémarrage puis connexion de l'agent (#38), nuit de veille puis envoi réel (#39).
- Rien n'est ajouté au build ni au manifeste par #31.

## Vérifications (#38, S10e Android 12, 2026-11-30)
- `RECEIVE_BOOT_COMPLETED` et `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` sont de niveau `normal` (`dumpsys package permission`).
- Agent activé : reconnexion sans ouvrir l'application. `BOOT_COMPLETED` est arrivé environ 2 min 20 après la fin du démarrage, téléphone déverrouillé.
- Après « Déconnecter » : le récepteur s'exécute, rien ne démarre.
- Après « Forcer l'arrêt » (`am force-stop`, 30 s d'attente, redémarrage normal) : l'application reste arrêtée et aucun processus n'est lancé cinq minutes après le démarrage. Un `adb reboot` immédiat n'enregistre pas cet arrêt forcé : essai non valable.
- L'exemption de batterie était accordée pendant les essais : la reprise sans exemption n'a pas été essayée sur l'appareil.
- Non provoqué : le refus de démarrage (`ForegroundServiceStartNotAllowedException`), dont le comportement de `stopSelf()` après un `startForeground` refusé.
- L'agent ne reprend qu'après le premier déverrouillage (préférences et Keystore). Pas de reprise après une mise à jour de l'application (`MY_PACKAGE_REPLACED`).
- Précision : changer d'adresse de backend efface l'activation, réécrite seulement une fois la nouvelle configuration enregistrée.

## Complément : refus du backend (décision du propriétaire, 2026-11-30)
- « Agent remplacé » (4001) et « token révoqué » (4003) effacent l'activation : sans cela, un téléphone remplacé reprendrait la connexion unique (ADR 0009) à son redémarrage et enverrait les SMS depuis sa SIM.
- Un 401 à la connexion la garde : la cause peut être corrigée côté serveur, et l'agent revient alors seul (une tentative par démarrage). Un token révoqué agent hors ligne est vu comme un 401.
- Le motif du refus n'est pas conservé : après un redémarrage, l'écran affiche « arrêté ».
- Non prouvé sur le S10e à la livraison de #38. Observé ensuite le 2026-11-30 pour le token révoqué (4003), pas pour le remplacement (4001) ni le 401 : notes d'essai non publiées.
