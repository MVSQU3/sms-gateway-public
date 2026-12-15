import type { FastifyReply } from "fastify";

interface Window {
  start: number;
  count: number;
}

/** Adresses suivies au plus par le frein d'authentification ; au-delà, la plus ancienne est oubliée. */
const MAX_TRACKED_CLIENTS = 10_000;

/** IPv4 telle quelle ; IPv6 réduite à son préfixe /64, qu'un seul client contrôle en entier. */
export function clientBucket(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("%")[0]!.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? [] : Array<string>(Math.max(8 - left.length - right.length, 0)).fill("0");
  const prefix = [...left, ...zeros, ...right].slice(0, 4);
  return `${prefix.map((group) => parseInt(group, 16).toString(16)).join(":")}::/64`;
}

function tooMany(reply: FastifyReply, start: number, windowMs: number): void {
  const retryAfter = Math.min(Math.max(Math.ceil((start + windowMs - Date.now()) / 1000), 1), Math.ceil(windowMs / 1000));
  void reply.code(429).header("retry-after", String(retryAfter)).send({ error: "Trop de requêtes" });
}

/**
 * Frein avant authentification (ADR 0008, complément #41) : échecs par adresse cliente.
 * La tentative est réservée avant la recherche en base, puis rendue si elle réussit ou si la
 * base est en panne : les requêtes simultanées sont donc bornées elles aussi.
 * Renvoie `null` si la requête a été refusée (429), sinon le résultat de `lookup`.
 */
export function createAuthThrottle(max: number, windowMs: number) {
  const windows = new Map<string, Window>();
  return async (
    ip: string,
    reply: FastifyReply,
    lookup: () => Promise<string | undefined>,
  ): Promise<string | undefined | null> => {
    const client = clientBucket(ip);
    const now = Date.now();
    let w = windows.get(client);
    if (!w || now - w.start >= windowMs) {
      windows.delete(client);
      if (windows.size >= MAX_TRACKED_CLIENTS) windows.delete(windows.keys().next().value!);
      w = { start: now, count: 0 };
      windows.set(client, w);
    }
    if (w.count >= max) {
      tooMany(reply, w.start, windowMs);
      return null;
    }
    w.count += 1;
    let failed = false;
    try {
      const id = await lookup();
      failed = id === undefined;
      return id;
    } finally {
      if (!failed) w.count -= 1;
    }
  };
}

export type AuthThrottle = ReturnType<typeof createAuthThrottle>;

/**
 * Limiteur à fenêtre fixe, en mémoire, par clé API (ADR 0008). Valable pour un seul
 * processus : le compteur est perdu au redémarrage.
 * Renvoie un garde `(apiKeyId, reply) => boolean` : false si la requête a été refusée (429).
 */
export function createRateLimiter(max: number, windowMs: number) {
  const windows = new Map<string, Window>();
  return (apiKeyId: string, reply: FastifyReply): boolean => {
    const now = Date.now();
    let w = windows.get(apiKeyId);
    if (!w || now - w.start >= windowMs) {
      w = { start: now, count: 0 };
      windows.set(apiKeyId, w);
    }
    if (w.count >= max) {
      tooMany(reply, w.start, windowMs);
      return false;
    }
    w.count += 1;
    return true;
  };
}
