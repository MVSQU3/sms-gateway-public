import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import type pg from "pg";
import type { Config } from "./config.js";
import { registerAuth } from "./auth.js";
import { createAuthThrottle, createRateLimiter } from "./rate-limit.js";
import { registerAgentWs } from "./agent.js";
import { registerMessageRoutes } from "./routes/messages.js";
import { registerGatewayRoutes } from "./routes/gateway.js";
import { markUnknownMessages, purgeExpiredBodies } from "./repo/messages.js";

const REDACTED_PATHS = [
  "req.headers.authorization",
  'req.headers["x-api-key"]',
  "headers.authorization",
  'headers["x-api-key"]',
  // Texte d'un SMS (RG-10) : jamais journalisé, même par erreur.
  "body",
  "*.body",
];

const PURGE_INTERVAL_MS = 60_000;

/** Purge des demandes expirées (ADR 0007) et passage en UNKNOWN (ADR 0012) : dès l'écoute, puis chaque minute. */
function registerMaintenance(app: FastifyInstance, pool: pg.Pool, retentionMs: number, unknownAfterMs: number): void {
  let timer: NodeJS.Timeout | undefined;
  const purge = () => {
    purgeExpiredBodies(pool, retentionMs)
      .then((count) => {
        if (count > 0) app.log.info({ count }, "demandes expirées purgées");
      })
      .catch((err: unknown) => {
        app.log.error({ err: err instanceof Error ? err.name : "erreur" }, "purge impossible");
      });
  };
  const sweepUnknown = () => {
    markUnknownMessages(pool, unknownAfterMs)
      .then((count) => {
        if (count > 0) app.log.info({ count }, "demandes passées en UNKNOWN");
      })
      .catch((err: unknown) => {
        app.log.error({ err: err instanceof Error ? err.name : "erreur" }, "balayage UNKNOWN impossible");
      });
  };
  app.addHook("onListen", async () => {
    purge();
    sweepUnknown();
    timer = setInterval(() => {
      purge();
      sweepUnknown();
    }, PURGE_INTERVAL_MS);
    timer.unref();
  });
  app.addHook("onClose", async () => {
    clearInterval(timer);
  });
}

export function buildApp(config: Config, logStream?: NodeJS.WritableStream,
  pool?: pg.Pool,
): FastifyInstance {
  const app = Fastify({
    // Derrière un proxy, l'adresse cliente vient de X-Forwarded-For, seulement s'il est de confiance.
    trustProxy: config.trustProxy ?? false,
    logger: {
      level: config.logLevel,
      redact: { paths: REDACTED_PATHS, censor: "[REDACTED]" },
      serializers: {
        // La chaîne de requête n'est jamais journalisée : un token passé par erreur dans l'URL
        // (?token=…) ne doit pas finir dans les logs (ADR 0009).
        req(req: FastifyRequest) {
          return {
            method: req.method,
            url: req.url.split("?")[0],
            host: req.host,
            remoteAddress: req.ip,
            remotePort: req.socket?.remotePort,
          };
        },
      },
      ...(logStream ? { stream: logStream } : {}),
    },
  });

  app.get("/health", async () => ({ status: "ok" }));

  if (pool) {
    // Un seul frein pour l'API et l'agent : mêmes adresses, même compteur.
    const throttle = createAuthThrottle(config.authFailureMax, config.rateLimitWindowMs);
    registerAuth(app, pool, createRateLimiter(config.rateLimitMax, config.rateLimitWindowMs), throttle);
    const agent = registerAgentWs(app, pool, config.agentHeartbeatMs, config.bodyRetentionMs, throttle);
    const quota = { limit: config.dailyLimit, tz: config.dailyLimitTz };
    registerMessageRoutes(app, pool, agent.dispatch, quota);
    registerGatewayRoutes(app, pool, agent, quota);
    registerMaintenance(app, pool, config.bodyRetentionMs, config.unknownAfterMs);
  }

  return app;
}
