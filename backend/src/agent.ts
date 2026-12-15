import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import type pg from "pg";
import { parseResult, type ResultReport } from "./domain/result.js";
import { applyResult, claimNextMessage } from "./repo/messages.js";
import type { AuthThrottle } from "./rate-limit.js";

export const AGENT_TOKEN_PREFIX = "smsgw_agent_";
export const AGENT_WS_PATH = "/agent/ws";

/** Codes de fermeture applicatifs (ADR 0009). */
const CLOSE_REPLACED = 4001;
const CLOSE_SILENCE = 4002;
const CLOSE_REVOKED = 4003;
const CLOSE_POLICY = 1008;

/** Limite des trames REÇUES : 4 Kio suffisent pour celles de l'agent (`task` est sortante). */
const MAX_FRAME_BYTES = 4096;
const MAX_INVALID_FRAMES = 3;
const SILENT_INTERVALS = 3;
/** Résultats en attente d'écriture par connexion (celui en cours compris). */
const MAX_PENDING_RESULTS = 100;
const WS_OPEN = 1;

export interface AgentGateway {
  /** Transmet les demandes PENDING à l'agent connecté ; sans effet s'il n'y en a pas. */
  dispatch: () => void;
  /** Token de l'agent dont le WebSocket est ouvert, s'il y en a un. */
  connectedTokenId: () => string | undefined;
  /** Silence au-delà duquel l'agent est considéré hors ligne (ADR 0009). */
  silenceTimeoutMs: number;
}

interface ConnectedAgent {
  socket: WebSocket;
  tokenId: string;
}

interface AgentEvents {
  connected: (agent: ConnectedAgent) => void;
  disconnected: (socket: WebSocket) => void;
  heartbeat: () => void;
  result: (agent: ConnectedAgent, report: ResultReport) => void;
}

/** Token agent : préfixe + 32 octets aléatoires en base64url. Seule son empreinte est stockée. */
export function generateAgentToken(): string {
  return `${AGENT_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

/** SHA-256 hexadécimal. Suffisant : le token a 256 bits d'entropie (ADR 0009). */
export function hashAgentToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Insère uniquement l'empreinte ; le token en clair n'est renvoyé qu'ici, une seule fois. */
export async function createAgentToken(pool: pg.Pool, label: string): Promise<{ id: string; token: string }> {
  const token = generateAgentToken();
  const res = await pool.query<{ id: string }>(
    "INSERT INTO agent_tokens (token_hash, label) VALUES ($1, $2) RETURNING id",
    [hashAgentToken(token), label],
  );
  return { id: res.rows[0]!.id, token };
}

/** Le token n'est lu que dans `Authorization: Bearer`, jamais dans l'URL (elle finit dans les logs). */
function extractAgentToken(req: FastifyRequest): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth !== "string") return undefined;
  return /^Bearer +(\S+)$/i.exec(auth)?.[1];
}

async function findActiveTokenId(pool: pg.Pool, token: string): Promise<string | undefined> {
  const res = await pool.query<{ id: string }>(
    "SELECT id FROM agent_tokens WHERE token_hash = $1 AND revoked_at IS NULL",
    [hashAgentToken(token)],
  );
  return res.rows[0]?.id;
}

type Frame = { type: "heartbeat" | "taskAck" } | { type: "result"; report: ResultReport };

/** Analyse la trame une seule fois : `undefined` si elle est invalide. */
function parseFrame(raw: unknown, isBinary: boolean): Frame | undefined {
  if (isBinary) return undefined;
  let frame: unknown;
  try {
    frame = JSON.parse(String(raw));
  } catch {
    return undefined;
  }
  if (typeof frame !== "object" || frame === null) return undefined;
  const { v, type } = frame as { v?: unknown; type?: unknown };
  if (v !== 1) return undefined;
  if (type === "heartbeat" || type === "taskAck") return { type };
  if (type !== "result") return undefined;
  const report = parseResult(frame as Record<string, unknown>);
  return report ? { type, report } : undefined;
}

/**
 * Endpoint WebSocket de l'agent (ADR 0009, #23). Authentification par token agent à l'upgrade
 * (401 identique si absent, inconnu ou révoqué). Connexion unique : la seconde remplace la
 * première (4001). Ping protocolaire à chaque intervalle : sans pong au passage suivant, la connexion
 * est coupée (pair disparu) ; la fermeture est journalisée (code, durée). Heartbeat enregistré ;
 * aucune trame pendant 3 intervalles → 4002 ;
 * token révoqué constaté au heartbeat → 4003 ; 3 trames invalides d'affilée → 1008.
 * Les demandes PENDING partent à la connexion, à chaque nouvelle demande et à chaque heartbeat.
 * Les résultats sont enregistrés un par un, dans l'ordre d'arrivée, puis acquittés ; un résultat
 * refusé ne reçoit pas d'`ack`.
 * Aucun contenu de trame n'est journalisé.
 */
export function registerAgentWs(
  app: FastifyInstance,
  pool: pg.Pool,
  heartbeatMs: number,
  retentionMs: number,
  throttle: AuthThrottle,
): AgentGateway {
  let current: ConnectedAgent | undefined;
  let dispatching = false;
  let requested = false;
  const silenceTimeoutMs = heartbeatMs * SILENT_INTERVALS;

  async function sendPending(): Promise<void> {
    for (;;) {
      const agent = current;
      if (!agent || agent.socket.readyState !== WS_OPEN) return;
      const message = await claimNextMessage(pool, agent.tokenId, retentionMs);
      if (!message) return;
      if (current !== agent || agent.socket.readyState !== WS_OPEN) {
        // Réservée mais non envoyée : elle reste PROCESSING, jamais renvoyée (RG-09, ADR 0009).
        app.log.warn({ messageId: message.id }, "tâche réservée non transmise");
        return;
      }
      const frame = {
        v: 1,
        type: "task",
        taskId: message.id,
        messageId: message.id,
        to: message.to,
        body: message.body,
      };
      agent.socket.send(JSON.stringify(frame), (err) => {
        if (err) app.log.warn({ messageId: message.id }, "échec de transmission de la tâche");
      });
      app.log.info({ messageId: message.id }, "tâche transmise à l'agent");
    }
  }

  // Une seule boucle d'envoi à la fois ; une demande arrivée pendant la boucle la fait recommencer.
  async function drain(): Promise<void> {
    dispatching = true;
    try {
      while (requested) {
        requested = false;
        await sendPending();
      }
    } catch (err) {
      app.log.error({ err: err instanceof Error ? err.name : "erreur" }, "transmission des tâches impossible");
    } finally {
      dispatching = false;
    }
  }

  const dispatch = () => {
    requested = true;
    if (!dispatching) void drain();
  };

  // File unique : un DELIVERED ne peut pas dépasser le SENT qui le précède, même après reconnexion.
  let results: Promise<void> = Promise.resolve();
  const pendingResults = new WeakMap<WebSocket, number>();

  async function record({ socket, tokenId }: ConnectedAgent, report: ResultReport): Promise<void> {
    const context = { messageId: report.taskId, status: report.status };
    const outcome = await applyResult(pool, tokenId, report);
    if (outcome === "revoked") {
      socket.close(CLOSE_REVOKED, "revoked");
    } else if (outcome === "rejected") {
      app.log.warn(context, "résultat refusé");
    } else {
      app.log.info({ ...context, outcome }, "résultat enregistré");
      if (socket.readyState !== WS_OPEN) return; // sans ack, l'agent réémettra le résultat
      socket.send(JSON.stringify({ v: 1, type: "ack", taskId: report.taskId, status: report.status }));
    }
  }

  function enqueueResult(agent: ConnectedAgent, report: ResultReport): void {
    const { socket } = agent;
    if (current?.socket !== socket) {
      app.log.warn({ messageId: report.taskId }, "résultat d'une connexion remplacée ignoré");
      return;
    }
    const pending = pendingResults.get(socket) ?? 0;
    if (pending >= MAX_PENDING_RESULTS) {
      app.log.warn({ messageId: report.taskId }, "file des résultats pleine, résultat ignoré");
      return;
    }
    pendingResults.set(socket, pending + 1);
    results = results
      .then(() => record(agent, report))
      .catch((err: unknown) => {
        const name = err instanceof Error ? err.name : "erreur";
        app.log.error({ messageId: report.taskId, err: name }, "résultat non enregistré");
      })
      .finally(() => {
        pendingResults.set(socket, pendingResults.get(socket)! - 1);
      });
  }

  // maxPayload borné : un porteur de token ne peut pas bloquer la boucle d'événements avec
  // une trame géante (dépassement → fermeture 1009).
  app.register(websocket, { options: { maxPayload: MAX_FRAME_BYTES } });
  app.register(async (scope) => {
    registerAgentRoute(scope, pool, silenceTimeoutMs, heartbeatMs, {
      connected(agent) {
        current?.socket.close(CLOSE_REPLACED, "replaced");
        current = agent;
        dispatch();
      },
      disconnected(socket) {
        if (current?.socket === socket) current = undefined;
      },
      heartbeat: dispatch,
      result: enqueueResult,
    }, throttle);
  });
  const connectedTokenId = () => (current?.socket.readyState === WS_OPEN ? current.tokenId : undefined);
  return { dispatch, connectedTokenId, silenceTimeoutMs };
}

function registerAgentRoute(
  app: FastifyInstance,
  pool: pg.Pool,
  silenceTimeoutMs: number,
  pingIntervalMs: number,
  events: AgentEvents,
  throttle: AuthThrottle,
): void {
  const tokenIds = new WeakMap<FastifyRequest, string>();

  app.get(
    AGENT_WS_PATH,
    {
      websocket: true,
      onRequest: async (req, reply) => {
        const token = extractAgentToken(req);
        const id = await throttle(req.ip, reply, async () => (token ? findActiveTokenId(pool, token) : undefined));
        if (id === null) return reply;
        if (!id) {
          return reply
            .code(401)
            .header("www-authenticate", "Bearer")
            .send({ error: "Token agent absent ou invalide" });
        }
        tokenIds.set(req, id);
        return undefined;
      },
    },
    (socket, req) => {
      const tokenId = tokenIds.get(req)!;

      const agent: ConnectedAgent = { socket, tokenId };
      events.connected(agent);

      let invalid = 0;
      let heartbeatInFlight = false;
      let silence: NodeJS.Timeout | undefined;
      const armSilence = () => {
        clearTimeout(silence);
        silence = setTimeout(() => socket.close(CLOSE_SILENCE, "silence"), silenceTimeoutMs);
      };
      armSilence();

      socket.on("message", (raw: unknown, isBinary: boolean) => {
        armSilence();
        const frame = parseFrame(raw, isBinary);
        if (frame === undefined) {
          invalid += 1;
          req.log.warn({ tokenId }, "trame agent invalide ignorée");
          if (invalid >= MAX_INVALID_FRAMES) socket.close(CLOSE_POLICY, "invalid frames");
          return;
        }
        invalid = 0;
        if (frame.type === "result") events.result(agent, frame.report);
        if (frame.type !== "heartbeat") return; // taskAck : sans effet sur le statut (ADR 0009)
        // Une seule écriture en vol par connexion : un flood de heartbeats ne sature pas le pool pg.
        if (heartbeatInFlight) return;
        heartbeatInFlight = true;
        pool
          .query<{ id: string }>(
            "UPDATE agent_tokens SET last_heartbeat_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id",
            [tokenId],
          )
          .then((res) => {
            if (res.rowCount === 0) socket.close(CLOSE_REVOKED, "revoked");
            else events.heartbeat();
          })
          .catch((err: unknown) => {
            req.log.error({ tokenId, err: err instanceof Error ? err.name : "erreur" }, "heartbeat non enregistré");
          })
          .finally(() => {
            heartbeatInFlight = false;
          });
      });

      // Ping protocolaire : un pair disparu (Wi-Fi coupé sans fermeture) ne répond plus. Sans pong
      // entre deux passages, la connexion est coupée au lieu de rester « ouverte » jusqu'au silence.
      let alive = true;
      socket.on("pong", () => {
        alive = true;
      });
      const pinger = setInterval(() => {
        if (!alive) {
          req.log.warn({ tokenId }, "agent sans réponse au ping, connexion coupée");
          socket.terminate();
          return;
        }
        alive = false;
        socket.ping();
      }, pingIntervalMs);

      const openedAt = Date.now();
      socket.on("close", (code: number) => {
        clearTimeout(silence);
        clearInterval(pinger);
        // Code et durée seulement : jamais le contenu d'une trame ni le motif envoyé par le pair.
        req.log.info({ tokenId, code, durationMs: Date.now() - openedAt }, "agent déconnecté");
        events.disconnected(socket);
      });
    },
  );
}
