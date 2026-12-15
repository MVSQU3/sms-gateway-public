# ADR 0016 — Maintenir l'agent joignable en veille (M3, #39)

- **Statut** : Option A retenue par le propriétaire le 2026-12-02 (essai en cours, #39 non validée). Confirmation de la permission `WAKE_LOCK` requise avant fusion.
- **Date** : 2026-12-02
- **Mise en œuvre** : `AgentWakeLock` et règle pure `wakeLockAction` (`domain/WakeLockPolicy.kt`). `WAKE_LOCK` vérifiée sur le S10e : `granted=true` à l'installation (`dumpsys package`), donc de niveau normal. **Écart avec le texte ci-dessous** : le wakelock est aussi tenu pendant `Reconnecting` (sinon le délai de reconnexion ne court pas processeur endormi) ; il est relâché à `Stopped` et `Refused`.

## Contexte
US-26 exige qu'un envoi déclenché par le réseau aboutisse après une longue veille. La nuit du 2026-12-01 au 2026-12-02 (S10e, Android 12, débranché, écran éteint) a échoué : notes d'essai non publiées.
- L'application a déjà le service au premier plan (`specialUse`, ADR 0010) et l'exemption d'optimisation de batterie (ADR 0013, standby bucket 5). Ni l'un ni l'autre n'a suffi.
- Le backend a fermé la connexion 35 fois avec `4002` (aucune trame pendant 3 intervalles, environ 90 s). 684 relevés d'état sur 740 étaient hors ligne. L'agent n'est revenu qu'aux réveils du processeur (fenêtres de maintenance du Doze, alarme de l'Horloge).
- La première coupure date d'une minute après le débranchement, en Doze léger. Le Wi-Fi est resté joignable (aucun `echec reseau`). La batterie est passée de 74 % à 68 % en environ 6 heures.
- Le code ne tient aucun wakelock : le heartbeat WebSocket est un `pingInterval` d'OkHttp ([`OkHttpAgentTransport.kt`](../../app/src/main/java/com/smsgateway/agent/OkHttpAgentTransport.kt)) et la reconnexion passe par `Handler.postDelayed` ([`AgentController.kt`](../../app/src/main/java/com/smsgateway/agent/AgentController.kt)). Ces minuteries ne courent pas quand le processeur dort.
- **Cause non prouvée** : aucune mesure ne distingue la veille du processeur d'une mise en veille du Wi-Fi par One UI.

Règles : pas de nouvelle permission sans ADR, aucun contournement des sécurités Android (RG-02), jamais de renvoi automatique d'un SMS (RG-09, RG-11).

## Options

| # | Option | Effet attendu | Coût et limites |
|---|---|---|---|
| A | **Wakelock partiel** (`PowerManager.PARTIAL_WAKE_LOCK`) tenu tant que l'agent est activé et connecté, relâché à la déconnexion | Le processeur reste éveillé : heartbeat et reconnexion tournent | Permission `WAKE_LOCK` (niveau `normal` attendu, à vérifier sur l'appareil comme pour l'ADR 0013). Consommation en veille à mesurer : l'essai a donné environ 1 %/h sans wakelock, le surcoût est inconnu. La doc dit que l'exemption de batterie permet de tenir des wakelocks partiels pendant Doze (ADR 0013) : à confirmer à l'essai |
| B | **Téléphone branché en permanence** (usage dédié), sans code | Pas de Doze tant qu'il charge | Aucune permission. Usure de la batterie ; dépend d'une prise ; ne couvre pas une coupure de courant |
| C | **Alarmes exactes** pendant le Doze (`setExactAndAllowWhileIdle`) pour le heartbeat | Réveils périodiques | Android limite ces alarmes en Doze (environ une toutes les 9 minutes, à confirmer dans la doc) : incompatible avec un heartbeat de 30 s, donc changement du protocole. Permission d'alarmes exactes accordée par l'utilisateur sur Android 12 (à confirmer) |
| D | **Notification push** (FCM) qui réveille l'application | Réveil sur demande, sans connexion permanente | Dépendance Firebase et Google Play Services, secret côté backend, métadonnées chez Google. Changement d'architecture, hors périmètre M3 |
| E | **Rien**, et consigner la limite : l'agent n'est joignable qu'écran allumé ou branché | Aucun | US-26 non tenue |
| F | **Essai sans code** : relever `AGENT_HEARTBEAT_MS` côté backend pour que la connexion survive au silence, puis refaire une nuit | Dit si la connexion reste ouverte et si un envoi réveille le téléphone | Une nuit de plus ; ne règle pas la cause si le processeur dort et ne répond pas. Les routeurs peuvent aussi couper une connexion inactive |

## Recommandation
- **A, avec B comme repli opérationnel** (sans code, à noter dans la documentation d'usage).
- Raison : la cause la plus compatible avec les relevés est l'absence de wakelock, la doc le permet pour une app exemptée (ADR 0013), et A garde le protocole actuel (aucun changement du backend ni de l'ADR 0009).
- **Le propriétaire peut préférer B seule** (aucune permission, aucune modification de code) si le téléphone reste dédié à la passerelle et branché.

Si A est retenue :
- **Permission** `WAKE_LOCK`, ajoutée par la tâche qui l'implémente, avec confirmation du propriétaire avant fusion.
- **Durée du wakelock** : prise à la connexion, relâchée à la déconnexion, au refus du backend (4001, 4003) et à l'arrêt du service. Jamais de wakelock sans service au premier plan.
- **Aucune tâche SMS ne dépend de lui** : un SMS déjà envoyé n'est jamais renvoyé (RG-09, RG-11).
- **Mesure à produire** : une nouvelle nuit complète (#39), avec niveau de batterie au départ et au matin, `batterystats` remis à zéro avant le débranchement, et le `POST` du matin envoyé avant de toucher le téléphone.

## Critères pour juger l'essai
- Connexion maintenue ou rétablie en moins de 3 minutes après chaque réveil, sans fermeture `4002` répétée.
- Un envoi déclenché par le réseau le matin, jusqu'à `DELIVERED`, reçu sur le second téléphone.
- Perte de batterie de la nuit consignée. Seuil à fixer par le propriétaire (il craignait de ne pas tenir la nuit).
- Si l'essai échoue encore : ne pas contourner Android ; revenir à B ou rouvrir C et D.

## Conséquences
- #39 reste non validée jusqu'à la nouvelle nuit.
- La limite actuelle (veille profonde de l'appareil) est décrite dans cet ADR ; les notes d'essai ne sont pas publiées.
- Le réglage « applications jamais en veille » n'est pas un repli : il ne traite pas la veille du processeur.
- Les affirmations sur Android (limite des alarmes en Doze, niveau de `WAKE_LOCK`, comportement des wakelocks pour une app exemptée) sont **à vérifier** dans la doc officielle (`docs/references.md`) et sur le S10e avant d'accepter l'ADR.
