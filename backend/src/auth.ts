import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { AGENT_WS_PATH } from "./agent.js";
import type { AuthThrottle } from "./rate-limit.js";

export const KEY_PREFIX = "smsgw_";

declare module "fastify" {
  interface FastifyRequest {
    /** Identifiant de la clé API authentifiée (défini par le hook d'authentification). */
    apiKeyId: string;
  }
}

/** Clé API : préfixe + 32 octets aléatoires en base64url. Seule son empreinte est stockée. */
export function generateApiKey(): string {
  return `${KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
}

/** SHA-256 hexadécimal. Suffisant : la clé a 256 bits d'entropie (ADR 0008). */
export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/** Insère uniquement l'empreinte ; la clé en clair n'est renvoyée qu'ici, une seule fois. */
export async function createApiKey(pool: pg.Pool, label: string): Promise<{ id: string; key: string }> {
  const key = generateApiKey();
  const res = await pool.query<{ id: string }>(
    "INSERT INTO api_keys (key_hash, label) VALUES ($1, $2) RETURNING id",
    [hashApiKey(key), label],
  );
  return { id: res.rows[0]!.id, key };
}

/** Extrait la clé de `Authorization: Bearer …` ou de `X-API-Key`. */
export function extractKey(req: FastifyRequest): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    const m = /^Bearer +(\S+)$/i.exec(auth);
    if (m) return m[1];
  }
  const x = req.headers["x-api-key"];
  if (typeof x === "string") return x.trim() || undefined;
  return undefined;
}

async function findActiveKeyId(pool: pg.Pool, key: string): Promise<string | undefined> {
  const res = await pool.query<{ id: string }>(
    "SELECT id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL",
    [hashApiKey(key)],
  );
  return res.rows[0]?.id;
}

function unauthorized(reply: FastifyReply) {
  // Même réponse pour clé absente, inconnue ou révoquée : on ne révèle pas la cause.
  return reply
    .code(401)
    .header("www-authenticate", "Bearer")
    .send({ error: "Clé API absente ou invalide" });
}

/** Seule route publique. Comparée à la route Fastify résolue (URL décodée), jamais à l'URL brute. */
const PUBLIC_ROUTES = new Set(["/health"]);

/**
 * Refus par défaut : toute requête est authentifiée avant le parsing du corps (hook onRequest),
 * sauf les routes publiques. Un test de préfixe sur l'URL brute serait contournable par
 * encodage (/%61pi/v1/…) car Fastify route sur l'URL décodée. Les URL inconnues reçoivent
 * aussi 401, sans révéler quelles routes existent. `throttle` freine une adresse après trop
 * d'échecs, avant toute recherche en base ; puis `afterAuth` (limitation du débit par clé).
 */
export function registerAuth(
  app: FastifyInstance,
  pool: pg.Pool,
  afterAuth: (apiKeyId: string, reply: FastifyReply) => boolean,
  throttle: AuthThrottle,
): void {
  app.decorateRequest("apiKeyId", "");
  app.addHook("onRequest", async (req, reply) => {
    const route = req.routeOptions.url ?? "";
    if (req.method === "GET" && PUBLIC_ROUTES.has(route)) return;
    // L'agent s'authentifie par son propre token (hook de la route, ADR 0009), pas par clé API.
    if (req.method === "GET" && route === AGENT_WS_PATH) return;
    const key = extractKey(req);
    const apiKeyId = await throttle(req.ip, reply, async () => (key ? findActiveKeyId(pool, key) : undefined));
    if (apiKeyId === null) return reply;
    if (!apiKeyId) return unauthorized(reply);
    req.apiKeyId = apiKeyId;
    if (!afterAuth(apiKeyId, reply)) return reply;
    return undefined;
  });
}
