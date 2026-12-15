# ADR 0010 — Permissions Android et trafic en clair local (M2, #21)

- **Statut** : Acceptée (plan de #21 validé par le propriétaire le 2026-11-25 : type `specialUse`, gabarit S)
- **Date** : 2026-11-25

## Contexte
M2 fait tenir au S10e une connexion WebSocket vers le backend (ADR 0009), écran éteint et application hors premier plan (ADR 0005). Cela demande des permissions que le manifeste ne déclare pas encore (seule `SEND_SMS` l'est) et, en local, du trafic non chiffré qu'Android refuse par défaut. Règle du projet : pas de nouvelle permission sans ADR. **Cette issue n'ajoute aucune permission** ; elle fixe ce que #27 et #28 ajoutent. Cible : `targetSdk` 36, `minSdk` 31.

## Décision
- **`INTERNET`** : permission normale (accordée à l'installation, pas de dialogue), requise par OkHttp pour le WebSocket. Aucune alternative : sans elle, aucune connexion réseau.
- **Foreground service** : le maintien de la connexion hors premier plan exige un service de premier plan. Depuis Android 14, il faut déclarer son type dans le manifeste et demander, en plus de `FOREGROUND_SERVICE`, la permission propre au type. Ajoutées par #28 :
  - `FOREGROUND_SERVICE` ;
  - `FOREGROUND_SERVICE_SPECIAL_USE` ;
  - `android:foregroundServiceType="specialUse"` sur le service, avec la `<property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE">` qui explique l'usage (passerelle SMS : connexion WebSocket persistante vers le backend personnel).
  - Le service est démarré depuis l'activité visible (action de l'utilisateur). Aucun démarrage au boot en M2.
- **Pourquoi `specialUse`** : c'est le type prévu pour les cas qu'aucun autre ne couvre, et il n'impose aucun prérequis d'exécution. Le dépôt n'est pas publié sur Google Play : la revue Play et la déclaration dans la Play Console ne s'appliquent pas. Si l'app était publiée, l'usage devrait y être déclaré.
- **Types écartés** (doc officielle, page « Foreground service types ») :
  - `remoteMessaging` : décrit comme le transfert de messages texte d'un appareil à un autre pour la continuité de l'utilisateur ; le but affiché ne correspond pas à une passerelle serveur. Alternative sérieuse si `specialUse` posait problème sur l'appareil.
  - `dataSync` : conçu pour des transferts de données ponctuels, la doc renvoie vers des alternatives (WorkManager, tâches initiées par l'utilisateur) ; ne convient pas à une connexion qui reste ouverte.
  - `connectedDevice` : exige des permissions Bluetooth, NFC, IR ou USB, ou des permissions réseau de changement d'état sans rapport avec le besoin.
  - `shortService` : durée d'environ 3 minutes, non redémarrable.
  - `systemExempted` : réservé (administrateur d'appareil, VPN, alarmes exactes…), refusé sinon.
- **`POST_NOTIFICATIONS`** (Android 13 et plus) : un service de premier plan affiche une notification. Le service reste démarrable sans la permission, mais la notification peut ne pas être visible. **Décision** : #27 demande `POST_NOTIFICATIONS` au runtime, avec un message qui explique pourquoi, car la notification est la seule preuve visible que l'agent est actif. En cas de refus, le service fonctionne quand même et l'écran principal affiche l'état de connexion. Cette permission sera ajoutée par #27 avec `INTERNET`.
- **Trafic en clair** :
  - Par défaut, depuis Android 9 (API 28), le trafic en clair est interdit pour toute app. La release **le garde interdit**.
  - **Debug seulement** : le fichier `network_security_config.xml` et l'attribut `android:networkSecurityConfig` vont dans le source set `debug` (`app/src/debug/`), comme l'était le déclencheur du spike #10 (ADR 0005). Raison : la section `debug-overrides` de la configuration ne gère que les ancres de confiance, pas le trafic en clair ; on isole donc par le source set.
  - **Limité à l'hôte du backend local** : une entrée `domain-config cleartextTrafficPermitted="true"` ne vise que l'hôte du backend de développement (nom ou IP du PC sur le réseau local, saisi à l'implémentation de #27). Jamais de `base-config` ouvert à tout. Les entrées de `domain-config` sont des noms de domaine ; **non vérifié** dans la doc : si une IP littérale est acceptée, et si les sous-réseaux sont exclus. #27 le prouve sur l'appareil ; à défaut d'IP, on utilise un nom d'hôte local.
  - **WSS différé** avec le VPS (ADR 0009) ; le jour où le backend sort du réseau local, le trafic en clair disparaît et cette exception est retirée.

## Conséquences
- Quatre permissions, justifiées ci-dessus : `INTERNET` et `POST_NOTIFICATIONS` (#27), `FOREGROUND_SERVICE` et `FOREGROUND_SERVICE_SPECIAL_USE` (#28). Chacune de ces PR modifie les permissions du manifeste : confirmation du propriétaire avant fusion.
- Le test réel sur le S10e reste la preuve : connexion tenue écran éteint, notification visible, absence d'exception `ForegroundServiceTypeNotAllowedException`.
- Non traité en M2, renvoyé à M3 : démarrage au boot, restrictions de démarrage depuis l'arrière-plan, mise en veille One UI et économie de batterie (ADR 0005).
- Le token agent et le `body` des tâches circulent en clair sur le réseau local en debug (ADR 0009) ; la release n'a aucun accès en clair.
