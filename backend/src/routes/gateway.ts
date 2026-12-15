import type { FastifyInstance } from "fastify";
import type pg from "pg";
import type { AgentGateway } from "../agent.js";
import { countDailySent, type DailyQuota } from "../repo/messages.js";

interface StatusRow {
  connected: boolean;
  last_heartbeat: Date | null;
}

/**
 * État de la passerelle (US-17). `connected` : le WebSocket de l'agent courant est ouvert, son
 * token n'est pas révoqué et son dernier heartbeat date de moins de `timeoutMs` (horloge de la
 * base, qui l'a écrit). `lastHeartbeat` : le plus récent enregistré, tous tokens confondus.
 */
export function registerGatewayRoutes(app: FastifyInstance, pool: pg.Pool, agent: AgentGateway, quota: DailyQuota): void {
  app.get(
    "/api/v1/gateway/status",
    {
      errorHandler: (err, req, reply) => {
        req.log.error({ code: err.code, name: err.name }, "erreur interne");
        return reply.code(500).send({ error: "Erreur interne" });
      },
    },
    async () => {
      const res = await pool.query<StatusRow>(
        `SELECT max(last_heartbeat_at) AS last_heartbeat,
                coalesce(bool_or(id = $1 AND revoked_at IS NULL
                  AND last_heartbeat_at > now() - make_interval(secs => $2)), false) AS connected
           FROM agent_tokens`,
        [agent.connectedTokenId() ?? null, agent.silenceTimeoutMs / 1000],
      );
      const row = res.rows[0]!;
      return {
        connected: row.connected,
        lastHeartbeat: row.last_heartbeat?.toISOString() ?? null,
        dailySent: await countDailySent(pool, quota.tz),
        dailyLimit: quota.limit,
      };
    },
  );
}
