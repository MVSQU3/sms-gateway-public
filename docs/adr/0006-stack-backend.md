# ADR 0006 — Stack du backend (M1)

- **Statut** : Acceptée (plan validé par le propriétaire le 2026-11-25)
- **Date** : 2026-11-25

## Contexte
M1 ajoute une API REST qui enregistre les demandes d'envoi de SMS dans PostgreSQL (RG-06 : le backend n'envoie jamais de SMS). Le cahier des charges impose Node.js + TypeScript, Fastify et PostgreSQL ; il demande aussi un domaine indépendant du framework et de la base (cahier l.545). Restent à choisir l'accès base, les migrations, la validation, les tests et le lint.

## Décision
| Élément | Choix |
|---|---|
| Langage / runtime | Node.js (24 sur la machine de développement) + TypeScript strict |
| Framework HTTP | Fastify |
| Base de données | PostgreSQL (18 en local) |
| Accès base | `pg` direct, sans ORM, requêtes SQL paramétrées uniquement |
| Migrations | `node-pg-migrate` : migrations SQL versionnées, rejouables (#13) |
| Validation d'entrée | Schémas JSON de Fastify, complétés par le domaine pur |
| Journalisation | Pino (intégré à Fastify) avec `redact` sur les champs sensibles (voir ADR 0007) |
| Tests | Vitest ; tests d'intégration sur une vraie base PostgreSQL de test (pas de mock de la base) |
| Lint / typecheck | ESLint + `tsc --noEmit` |
| Structure | Dossier `backend/` à la racine, paquet npm indépendant de l'application Android |
| Domaine | Code pur (E.164, statuts, transitions) sans import de Fastify ni de `pg` |

## Alternatives écartées
- **ORM (Prisma, TypeORM)** : dépendance lourde pour deux tables ; le SQL reste lisible et testable.
- **Jest** : plus de configuration TypeScript ; Vitest suffit et démarre plus vite.
- **Mock de PostgreSQL dans les tests** : un mock ne prouve ni l'unicité de la clé d'idempotence ni les migrations.

## Conséquences
- #12 crée `backend/` avec `GET /health`, la configuration par variables d'environnement et les commandes dans le `README.md`.
- Une base PostgreSQL locale est requise pour les tests d'intégration ; sa configuration passe par une variable d'environnement, jamais par un secret dans le dépôt.
- Hachage des clés API et limitation du débit : choix à faire en #18 ; OpenAPI : fichier `docs/openapi.json` écrit à la main (#19), sans dépendance ; `@fastify/swagger` écarté car il imposerait des schémas Fastify sur toutes les routes. La cohérence doc/code est vérifiée par `backend/test/openapi.test.ts`.
- Toute dépendance supplémentaire hors de ce tableau demande un ADR ou une mention dans la PR.
