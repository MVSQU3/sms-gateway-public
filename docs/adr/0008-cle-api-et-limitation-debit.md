# ADR 0008 — Clé API et limitation du débit (M1, #18)

- **Statut** : Acceptée (plan de #18 validé par le propriétaire le 2026-11-25)
- **Date** : 2026-11-25

## Contexte
L'ADR 0006 laissait à #18 le choix du hachage des clés API et de la limitation du débit. Les routes `/api/v1` étaient ouvertes (clé « bootstrap-local » sans secret) depuis #15.

## Décision
- **Transport** : `Authorization: Bearer <clé>`, ou `X-API-Key: <clé>`. Les deux en-têtes sont masqués dans les logs (`redact`). `GET /health` reste ouvert.
- **Clé** : préfixe `smsgw_` + 32 octets aléatoires (base64url), générée par `generateApiKey`. Elle n'est affichée qu'une fois, à la création (`npm run create-key -- <label>`), jamais stockée en clair, jamais dans le dépôt.
- **Hachage** : SHA-256 hexadécimal dans `api_keys.key_hash` (colonne `UNIQUE`). Un hachage lent (bcrypt, argon2) n'apporterait rien : la clé a 256 bits d'entropie, contrairement à un mot de passe. La recherche se fait par l'empreinte.
- **401** : en-tête absent, schéma inconnu, clé inconnue ou clé révoquée (`revoked_at` non nul) donnent la même réponse `{error}` avec `WWW-Authenticate: Bearer`, pour ne pas révéler la cause. L'authentification s'exécute dans un hook `onRequest`, donc avant le parsing et la validation du corps. **Refus par défaut** : toute requête est authentifiée, sauf `GET /health` identifié par la route Fastify résolue. Un filtre sur le préfixe de l'URL brute est contournable par encodage (`/%61pi/v1/messages`, constat de l'audit de sécurité) ; les URL inconnues donnent donc aussi 401.
- **429** : fenêtre fixe, en mémoire, par clé API, comptée après l'authentification (une clé invalide ne crée aucun compteur). `RATE_LIMIT_MAX` (défaut 60) et `RATE_LIMIT_WINDOW_MS` (défaut 60000), entiers strictement positifs sinon le démarrage échoue. Réponse 429 `{error}` avec `Retry-After` en secondes (entre 1 et la fenêtre). Le compteur est commun à toutes les routes `/api/v1`, y compris pour les requêtes ensuite refusées en 400 ou 404.

## Conséquences
- Le compteur est perdu au redémarrage et n'est pas partagé entre instances : acceptable pour un seul processus en M1. À remplacer (Redis ou table) avant tout déploiement multi-instance.
- Fenêtre fixe : une rafale à cheval sur deux fenêtres peut atteindre jusqu'à deux fois la limite.
- Pas d'API de révocation en M1 : on révoque en base (`UPDATE api_keys SET revoked_at = now() WHERE id = …`).
- Une clé perdue ne se récupère pas : on en crée une nouvelle.

## Complément (#41, 2026-11-30) : frein avant authentification
L'exposition publique ajoute un risque : chaque requête à clé inconnue interrogeait la base sans jamais recevoir de 429 (constat de l'audit de sécurité de la préparation de #41).

- **Frein par adresse cliente**, avant la recherche en base, commun à l'API et au WebSocket de l'agent : `AUTH_FAILURE_MAX` échecs (défaut 60) par `RATE_LIMIT_WINDOW_MS`, puis 429 avec `Retry-After`. La tentative est réservée avant la recherche, donc les requêtes simultanées sont bornées ; un succès ou une panne de base la rend.
- **IPv6** regroupées par préfixe /64. En mémoire, 10 000 adresses au plus (la plus ancienne est oubliée).
- **`TRUST_PROXY`** (absent par défaut : `X-Forwarded-For` ignoré) désigne les proxys crus ; le déploiement (ADR 0017, ex-`deploy/compose.yml` de l'ADR 0015) le règle sur `uniquelocal`.
- **Limites** : une adresse bloquée l'est aussi pour ses clés valides (clients derrière une même adresse compris) ; plus de `AUTH_FAILURE_MAX` requêtes valides en cours de vérification depuis une même adresse reçoivent aussi 429 ; une attaque répartie sur de nombreuses adresses n'est pas arrêtée.
