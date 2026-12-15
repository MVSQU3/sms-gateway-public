# CAHIER DES CHARGES
# SMS Gateway — Passerelle SMS Android

**Version :** 1.0  
**Type de projet :** Application Android native + API SMS  
**Environnement de développement :** Claude Code local  
**Statut :** Nouveau projet — Proof of Concept

---

# 1. Présentation du projet

## 1.1. Contexte

Le projet consiste à transformer un smartphone Android en passerelle SMS capable d'envoyer des messages à la demande d'applications externes.

Le smartphone utilisera sa carte SIM et le réseau mobile de son opérateur pour transmettre les SMS.

L'objectif est de disposer d'une infrastructure SMS personnelle, utilisable par plusieurs applications développées par le propriétaire du système.

Exemples d'utilisation :
- Envoi de codes OTP lors de l'inscription ou de la connexion à une application.
- Envoi de notifications transactionnelles.
- Confirmation d'opérations.
- Alertes automatiques générées par des applications.
- Expérimentation technique autour des API Android et des communications entre services.

Le projet est initialement destiné à un usage personnel et à faible volume.

## 1.2. Objectifs

Construire progressivement un système permettant :

1. D'envoyer des SMS depuis un smartphone Android.
2. De piloter les envois depuis une API REST.
3. De permettre à plusieurs applications de consommer cette API.
4. De suivre les statuts des SMS.
5. De gérer les erreurs, les nouvelles tentatives et les pertes de connexion.
6. De surveiller l'état de disponibilité du smartphone.

## 1.3. Périmètre initial

| Paramètre | Valeur |
|---|---|
| Fonctionnement | Envoi uniquement |
| Nombre de téléphones | 1 |
| Nombre de cartes SIM | 1 |
| Volume | Quelques dizaines de SMS par jour |
| Utilisation | OTP et notifications |
| Téléphone | Samsung Galaxy S10e |
| Système | Android 12 |
| Environnement | Android Studio + VS Code |
| Développeur | Claude Code local |

---

# 2. Architecture générale envisagée

Le système sera composé de deux applications principales :

- Un backend central chargé de recevoir, valider et organiser les demandes d'envoi.
- Un agent Android chargé de communiquer avec le backend et d'envoyer physiquement les SMS via la carte SIM.

## 2.1. Architecture logique

Application cliente (React, Node.js ou autre)
↓ HTTPS
Backend SMS Gateway (Node.js)
↓
PostgreSQL — File d'attente persistante
↓ WebSocket sécurisé
Agent Android (Kotlin)
↓ Android SmsManager
Carte SIM
↓
Réseau mobile de l'opérateur
↓
Téléphone du destinataire

Le téléphone doit initier lui-même la connexion avec le backend. Il ne doit pas être nécessaire de rendre le smartphone directement accessible depuis Internet.

## 2.2. Technologies envisagées

| Composant | Technologie |
|---|---|
| Application Android | Kotlin |
| Interface Android | Jetpack Compose ou solution native adaptée |
| Envoi SMS | Android SmsManager |
| Backend | Node.js + TypeScript |
| Framework API | Fastify |
| Base de données | PostgreSQL |
| Communication | WebSocket sécurisé (WSS) |
| Client HTTP | À déterminer selon les besoins |
| Construction Android | Gradle |
| Déploiement Android | APK de débogage puis APK de production |
| Déploiement backend | VPS Linux |

Ces choix constituent une proposition initiale. Ils doivent être évalués et éventuellement ajustés après inspection de l'environnement et validation technique.

Redis, BullMQ et une infrastructure distribuée ne sont pas nécessaires pour le volume initial.

---

# 3. PHASE 0 — Étude de faisabilité technique

**Priorité absolue : ne pas commencer par le développement complet du système.**

Avant toute architecture complexe, vérifier que le téléphone permet réellement à une application tierce de transmettre des SMS.

## 3.1. Inspection de l'environnement

Vérifier :

- La version d'Android Studio.
- La version du JDK.
- La disponibilité de Gradle.
- La version de l'Android SDK.
- La disponibilité des Android Platform Tools.
- La reconnaissance du Samsung S10e par ADB.
- L'activation du débogage USB.
- La disponibilité de la fonctionnalité de téléphonie SMS.

Commandes utiles :

```bash
adb devices
adb shell getprop ro.build.version.release
adb shell getprop ro.build.version.sdk
```

## 3.2. Vérification de SEND_SMS

C'est un point critique.

La permission `android.permission.SEND_SMS` est une permission dangereuse et hard-restricted.

Il faut vérifier précisément :

- Les conditions d'obtention de cette permission sous Android 12.
- Les restrictions appliquées aux applications installées manuellement.
- Le comportement d'une installation effectuée via ADB.
- La possibilité réelle d'utiliser SmsManager après installation.
- Les éventuelles restrictions propres à Samsung One UI.

Ne pas considérer qu'une simple déclaration dans AndroidManifest.xml suffit.

Ne pas contourner les mécanismes de sécurité Android.

Si la permission ne peut pas être obtenue dans les conditions normales de notre installation, documenter le problème et rechercher une solution officiellement prise en charge avant de poursuivre.

## 3.3. Livrable attendu

Un rapport technique indiquant :

- Les possibilités réelles de l'appareil.
- Les permissions nécessaires.
- Les restrictions rencontrées.
- La méthode d'installation retenue.
- Les éventuels blocages.
- Une recommandation sur la faisabilité du projet.

**Critère de validation :** obtenir la capacité effective d'envoyer un SMS depuis une application Android développée par nos soins.

---

# 4. PHASE 1 — Application Android autonome (POC)

Cette phase doit être développée et testée avant le backend.

## 4.1. Objectif

Créer une application Android minimale permettant de saisir un numéro, un message et de déclencher un envoi SMS via la carte SIM.

L'application doit fonctionner indépendamment de tout serveur.

## 4.2. Interface utilisateur

Prévoir un écran principal avec :

- Un champ de numéro destinataire.
- Un champ de message.
- Un bouton d'envoi.
- Un indicateur de disponibilité de la permission.
- Un indicateur de disponibilité de la SIM.
- Un affichage du résultat de l'envoi.

Exemple conceptuel :

```text
SMS Gateway - Test

État : Prêt

Destinataire :
[ +225........................ ]

Message :
[ Votre code est 123456...... ]

[ ENVOYER LE SMS ]

Résultat :
En attente
```

L'interface doit rester simple. Aucun travail graphique complexe n'est nécessaire.

## 4.3. Fonctionnalités

### A. Gestion des permissions

- Déclarer SEND_SMS dans le manifeste.
- Vérifier les permissions disponibles au démarrage.
- Gérer correctement les refus et les permissions indisponibles.
- Afficher clairement les instructions nécessaires.

### B. Envoi SMS

Utiliser l'API Android officielle SmsManager.

Prévoir :
- La validation du numéro.
- La validation du message.
- La gestion des SMS simples.
- La gestion des SMS multipart lorsque le message dépasse la capacité d'un segment.
- La gestion des erreurs de transmission.

### C. Retour d'état

Distinguer :

- Demande d'envoi déclenchée.
- SMS accepté par le réseau depuis le téléphone.
- Échec d'envoi.
- Accusé de livraison reçu, lorsqu'il est disponible.

Ne jamais présenter le statut SENT comme une preuve que le destinataire a reçu le SMS.

### D. Journalisation

Afficher les dernières opérations avec :

- Numéro destinataire.
- Date et heure.
- Message ou aperçu du message.
- Résultat.
- Motif d'échec éventuel.

Ne pas exposer de codes OTP dans les journaux de production.

## 4.4. Critères de validation

La phase est considérée comme validée lorsque :

1. L'application est installée sur le Samsung S10e.
2. La permission d'envoi SMS est effectivement disponible.
3. Un SMS est envoyé vers un autre téléphone.
4. Le résultat de l'envoi est correctement interprété.
5. Les erreurs sont correctement gérées.

Ne pas poursuivre vers la phase suivante tant que ce test n'est pas validé.

---

# 5. PHASE 2 — Développement du backend SMS Gateway

Cette phase commence uniquement après validation de l'envoi SMS natif.

## 5.1. Objectif

Développer une API REST qui permettra aux applications externes de demander l'envoi de SMS.

Le backend ne doit pas envoyer directement les messages. Il doit transmettre les tâches au téléphone connecté.

## 5.2. API REST

Prévoir au minimum les endpoints suivants.

### Envoyer un SMS

```http
POST /api/v1/messages
```

Exemple :

```json
{
  "to": "+2250700000000",
  "message": "Votre code de vérification est 458921"
}
```

Réponse attendue :

```json
{
  "success": true,
  "data": {
    "messageId": "uuid",
    "status": "PENDING"
  }
}
```

Le serveur retourne HTTP 202 lorsque la demande a été acceptée et mise en file d'attente.

### Consulter un SMS

```http
GET /api/v1/messages/:messageId
```

Retourner les informations relatives à la demande et son état actuel.

### Consulter l'état de la passerelle

```http
GET /api/v1/gateway/status
```

Exemple :

```json
{
  "connected": true,
  "device": "Samsung Galaxy S10e",
  "lastHeartbeat": "2026-11-25T08:00:00Z",
  "dailySent": 12,
  "dailyLimit": 50
}
```

### Historique des SMS

```http
GET /api/v1/messages
```

Prévoir une pagination et des filtres par statut et période.

## 5.3. Authentification et sécurité

L'API doit être protégée.

Prévoir :

- Une authentification par clé API pour les applications clientes.
- Un mécanisme d'authentification distinct pour l'agent Android.
- Des tokens révocables.
- Une communication HTTPS/WSS obligatoire.
- Une validation stricte des données.
- Une limitation du nombre de demandes.
- Une limite quotidienne configurable.
- Une protection contre les doublons via une clé d'idempotence.

Les identifiants du téléphone ne doivent jamais être codés en dur dans le dépôt.

---

# 6. PHASE 3 — Communication entre le backend et Android

## 6.1. Principe

Le téléphone doit établir une connexion WebSocket sécurisée vers le backend.

Cette connexion permettra :

- De signaler que le téléphone est disponible.
- De recevoir les demandes d'envoi.
- D'envoyer les résultats des opérations.
- De recevoir certaines instructions de contrôle.

Le backend ne doit pas dépendre d'une connexion entrante vers le smartphone.

## 6.2. Gestion de la connexion

Prévoir :

- Une reconnexion automatique.
- Un délai progressif entre les tentatives de reconnexion (exponential backoff).
- Un heartbeat périodique.
- Une détection des pertes de connexion.
- Une authentification lors de la connexion.
- Une notification visuelle lorsque la passerelle est déconnectée.

## 6.3. Fonctionnement en arrière-plan

Le téléphone doit pouvoir rester opérationnel sans garder l'application ouverte à l'écran.

Étudier l'utilisation d'un Foreground Service Android avec notification permanente.

Attention aux restrictions Android 12 concernant le démarrage des services au premier plan depuis l'arrière-plan.

Le service doit être démarré explicitement par l'utilisateur depuis l'application.

Prévoir également :
- Une action pour démarrer le service.
- Une action pour l'arrêter.
- Un indicateur de connexion.
- Une gestion de la perte d'Internet.
- Une stratégie de reprise après arrêt ou redémarrage de l'application.

Ne pas promettre un fonctionnement 100 % autonome après redémarrage du téléphone sans l'avoir validé expérimentalement.

---

# 7. PHASE 4 — Gestion de la file d'attente et fiabilité

## 7.1. Cycle de vie d'un SMS

Prévoir les statuts suivants :

| Statut | Description |
|---|---|
| PENDING | Demande enregistrée |
| PROCESSING | Affectée à l'agent Android |
| SENT | Envoi accepté par le réseau mobile |
| DELIVERED | Accusé de livraison reçu |
| FAILED | Échec d'envoi confirmé |
| UNKNOWN | Résultat impossible à déterminer |

Le statut UNKNOWN est important : si le téléphone tombe en panne après la transmission au réseau mais avant la confirmation au serveur, il ne faut pas renvoyer aveuglément le même SMS.

## 7.2. Persistance

Le backend doit conserver les demandes dans PostgreSQL.

Le téléphone doit également disposer d'une petite base de données locale, par exemple Room, pour mémoriser les opérations reçues et leur état.

## 7.3. Gestion des doublons

Un même message ne doit pas être envoyé plusieurs fois simplement parce que le WebSocket s'est reconnecté.

Chaque opération doit posséder un identifiant unique.

Il faut prévoir :
- L'identification des tâches déjà reçues.
- La persistance locale de leur état.
- La confirmation de réception.
- Une politique explicite pour les résultats ambigus.
- Une reprise contrôlée après interruption.

Ne pas prétendre fournir une garantie d'envoi exactement une fois : les interruptions entre transmission radio et confirmation peuvent rendre le résultat ambigu.

## 7.4. Gestion des erreurs

Prendre en compte :

- Absence de SIM.
- SIM désactivée.
- Absence de réseau mobile.
- Téléphone hors ligne.
- Absence de crédit ou restriction opérateur.
- Permission SMS indisponible.
- Numéro invalide.
- Message invalide.
- Erreur du modem.
- Échec de transmission.
- Expiration d'une tâche.

Les nouvelles tentatives doivent être limitées et ne jamais provoquer des envois en double non maîtrisés.

---

# 8. PHASE 5 — Tableau de bord Android

L'application devra progressivement évoluer vers un petit tableau de contrôle.

Informations à afficher :

### État général
- Passerelle active ou inactive.
- Connexion au backend.
- Dernière communication avec le serveur.
- État de la SIM.
- Disponibilité du réseau.

### Statistiques
- Nombre de SMS envoyés aujourd'hui.
- Nombre de SMS échoués.
- Nombre de SMS en attente.
- Limite quotidienne configurée.

### Contrôle
- Démarrer la passerelle.
- Arrêter la passerelle.
- Tester l'envoi.
- Consulter l'historique.

Aucun système complexe de gestion multi-utilisateurs n'est demandé.

---

# 9. PHASE 6 — Gestion des OTP

Les OTP représentent un cas d'utilisation important.

Le système doit pouvoir transporter des messages de vérification contenant des codes temporaires.

Cependant, la génération et la validation des OTP doivent rester sous la responsabilité des applications clientes.

La passerelle SMS doit uniquement assurer leur transmission.

Mesures de sécurité recommandées :

- Ne pas enregistrer les codes OTP en clair dans les logs.
- Ne pas conserver inutilement le contenu des messages.
- Limiter les envois par numéro de téléphone.
- Prévoir des quotas par application cliente.
- Ne pas permettre de contourner les limites d'envoi.
- Utiliser des connexions chiffrées.

---

# 10. Architecture logicielle et qualité du code

## 10.1. Application Android

Privilégier une architecture simple et maintenable.

Séparer raisonnablement :

- Présentation.
- Logique métier.
- Accès aux fonctionnalités Android.
- Communication réseau.
- Persistance locale.

Ne pas introduire des abstractions complexes sans justification.

## 10.2. Backend

Organiser le backend autour de responsabilités distinctes :

- API HTTP.
- Authentification.
- Gestion des demandes SMS.
- Gestion du téléphone.
- File d'attente.
- Communication WebSocket.
- Persistance.
- Journalisation.

La logique métier ne doit pas être directement dépendante du framework Fastify ou de PostgreSQL.

## 10.3. Tests

Prévoir des tests ciblés :

- Validation des numéros.
- Validation des messages.
- Gestion des permissions.
- Gestion des statuts.
- Gestion des doublons.
- Gestion des déconnexions.
- Authentification.
- Quotas.
- Gestion des erreurs.

Les tests unitaires doivent être complétés par des tests réels sur le Samsung S10e.

---

# 11. Installation et exploitation

## 11.1. Développement

Claude Code doit travailler localement.

Outils disponibles :

- Android Studio.
- VS Code.
- Android SDK.
- ADB.
- Gradle.

Claude doit être capable de :
- Créer et modifier le projet.
- Compiler l'application.
- Générer un APK.
- Installer l'application via ADB lorsque cela est possible.
- Consulter les logs Android.
- Corriger les erreurs de compilation.

Commandes indicatives :

```bash
adb devices
./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb logcat
```

## 11.2. Backend

Le backend sera destiné à être déployé sur un VPS Linux.

Prévoir :
- Configuration par variables d'environnement.
- PostgreSQL.
- HTTPS.
- WSS.
- Logs exploitables.
- Sauvegardes de la base.
- Redémarrage automatique du backend en cas de panne.

---

# 12. Critères d'acceptation du projet

Le projet global sera considéré comme fonctionnel lorsque les scénarios suivants auront été validés.

| N° | Scénario | Résultat attendu |
|---|---|---|
| 1 | Envoyer un SMS depuis Android | SMS transmis |
| 2 | Demander un SMS via l'API | Demande enregistrée |
| 3 | Téléphone connecté | Tâche reçue |
| 4 | Téléphone déconnecté | Tâche conservée en attente |
| 5 | Téléphone reconnecté | Reprise contrôlée |
| 6 | Mauvais numéro | Erreur correctement retournée |
| 7 | Échec opérateur | Statut d'échec enregistré |
| 8 | SMS livré | Accusé de livraison enregistré si disponible |
| 9 | Même requête répétée | Pas de doublon non maîtrisé |
| 10 | Quota quotidien dépassé | Nouvelle demande refusée |
| 11 | Agent Android arrêté | Passerelle déclarée indisponible |
| 12 | Application cliente non autorisée | Requête rejetée |

---

# 13. Contraintes et éléments hors périmètre

Le projet initial ne doit PAS inclure :

- La réception de SMS.
- La gestion de plusieurs cartes SIM.
- La gestion de plusieurs téléphones.
- La gestion de plusieurs opérateurs simultanément.
- Une interface web d'administration complète.
- Une architecture microservices.
- Un système commercial de vente de SMS.
- Une infrastructure de plusieurs milliers de SMS quotidiens.
- Une application publiée sur Google Play.

Ces éléments pourront être étudiés ultérieurement.

Le volume de quelques dizaines de SMS par jour doit guider les choix techniques.

---

# 14. Organisation du travail demandée à Claude Code

Le développement doit être progressif et contrôlé.

## Étape A — Audit préalable

Avant d'écrire du code :

1. Inspecter l'environnement local.
2. Vérifier les outils Android disponibles.
3. Vérifier la connexion ADB avec le Samsung S10e.
4. Vérifier les restrictions liées à SEND_SMS.
5. Étudier les contraintes Android 12.
6. Produire un rapport de faisabilité.

## Étape B — Proposition technique

Présenter :
- L'architecture proposée.
- L'organisation des dossiers.
- Les dépendances nécessaires.
- Les choix techniques et leurs justifications.
- Les risques identifiés.
- Les éventuelles alternatives.

Les propositions de ce cahier des charges ne sont pas des décisions techniques irrévocables. Claude doit les évaluer et signaler toute mauvaise décision avant de la mettre en œuvre.

## Étape C — POC Android

Développer uniquement l'application autonome décrite en phase 1.

Compiler, installer et tester sur le véritable appareil.

Ne pas développer le backend tant que l'envoi SMS réel n'est pas validé.

## Étape D — Développement du backend

Après validation du POC :
- Développer l'API.
- Mettre en place PostgreSQL.
- Développer la communication WebSocket.
- Connecter l'agent Android.
- Tester le cycle complet.

## Étape E — Stabilisation

Effectuer des tests prolongés sur plusieurs jours.

Vérifier :
- Les reconnexions.
- La stabilité du service.
- Les erreurs réseau.
- La consommation de batterie.
- Les doublons.
- La cohérence des statuts.

## Règles de collaboration

- Ne pas développer toutes les phases simultanément.
- Ne pas introduire de dépendances inutiles.
- Ne pas surarchitecturer le MVP.
- Ne pas masquer les limitations d'Android.
- Ne pas considérer qu'une compilation réussie signifie que le système fonctionne.
- Tester sur le véritable Samsung S10e autant que possible.
- Documenter les commandes nécessaires.
- Fournir un bilan à la fin de chaque phase.
- Signaler explicitement tout blocage technique.

---

# 15. Livrables attendus

1. Rapport de faisabilité Android.
2. Code source complet de l'application Kotlin.
3. APK installable.
4. Documentation d'installation Android.
5. Code source complet du backend Node.js.
6. Schéma de la base PostgreSQL.
7. Documentation de l'API REST.
8. Documentation du protocole WebSocket.
9. Documentation de déploiement VPS.
10. Rapport de tests et limitations connues.

---

# 16. Première mission à exécuter

**Ne commence pas à développer l'ensemble du projet.**

Ta première mission est uniquement d'effectuer l'audit technique et la preuve de faisabilité sur le Samsung Galaxy S10e sous Android 12.

Je veux savoir si notre application peut effectivement utiliser SmsManager pour envoyer un SMS avec notre méthode d'installation locale.

Présente d'abord :
- Les résultats de l'inspection.
- Les contraintes liées à SEND_SMS.
- La méthode d'installation techniquement valide.
- Les éventuels blocages.
- Le plan minimal du POC.

Ensuite, développe et teste le POC si les conditions techniques sont réunies.

Le succès de cette première mission conditionne la suite du projet.