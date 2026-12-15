import type pg from "pg";
import { decideResult, resultSources, type ResultReport, type ResultState } from "../domain/result.js";

export interface MessageView {
  messageId: string;
  to: string;
  status: string;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  sentAt: Date | null;
  deliveredAt: Date | null;
}

/** Lit l'état d'une demande de la clé API donnée. Ne sélectionne jamais `body` (ADR 0007). */
export async function findMessage(
  pool: pg.Pool,
  apiKeyId: string,
  id: string,
): Promise<MessageView | null> {
  const res = await pool.query<MessageRow>(
    `SELECT id, to_number, status, failure_reason, created_at, updated_at, sent_at, delivered_at
     FROM messages WHERE id = $1 AND api_key_id = $2`,
    [id, apiKeyId],
  );
  const r = res.rows[0];
  return r ? toView(r) : null;
}

interface MessageRow {
  id: string;
  to_number: string;
  status: string;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
  sent_at: Date | null;
  delivered_at: Date | null;
}

function toView(r: MessageRow): MessageView {
  return {
    messageId: r.id,
    to: r.to_number,
    status: r.status,
    failureReason: r.failure_reason,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    sentAt: r.sent_at,
    deliveredAt: r.delivered_at,
  };
}

export interface ListFilters {
  limit: number;
  offset: number;
  status?: string;
  from?: Date;
  to?: Date;
}

/** Historique de la clé API, du plus récent au plus ancien. Ne sélectionne jamais `body`. */
export async function listMessages(
  pool: pg.Pool,
  apiKeyId: string,
  f: ListFilters,
): Promise<MessageView[]> {
  const params: unknown[] = [apiKeyId];
  const where = ["api_key_id = $1"];
  if (f.status !== undefined) {
    params.push(f.status);
    where.push(`status = $${params.length}`);
  }
  if (f.from) {
    params.push(f.from);
    where.push(`created_at >= $${params.length}`);
  }
  if (f.to) {
    params.push(f.to);
    where.push(`created_at < $${params.length}`);
  }
  params.push(f.limit, f.offset);
  const res = await pool.query<MessageRow>(
    `SELECT id, to_number, status, failure_reason, created_at, updated_at, sent_at, delivered_at
     FROM messages WHERE ${where.join(" AND ")}
     ORDER BY created_at DESC, id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return res.rows.map(toView);
}

export interface ClaimedMessage {
  id: string;
  to: string;
  body: string;
}

/**
 * Réserve la plus ancienne demande transmissible : PENDING → PROCESSING en une seule requête,
 * AVANT l'envoi à l'agent (RG-09, ADR 0009). Rien n'est réservé si le token est révoqué ou si la
 * demande a dépassé la rétention.
 */
export async function claimNextMessage(
  pool: pg.Pool,
  agentTokenId: string,
  retentionMs: number,
): Promise<ClaimedMessage | null> {
  const res = await pool.query<{ id: string; to_number: string; body: string }>(
    `UPDATE messages SET status = 'PROCESSING', updated_at = now()
     WHERE id = (
       SELECT id FROM messages
       WHERE status = 'PENDING' AND body IS NOT NULL
         AND created_at > now() - $2::double precision * interval '1 millisecond'
       ORDER BY created_at, id
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     AND status = 'PENDING'
     AND EXISTS (SELECT 1 FROM agent_tokens WHERE id = $1 AND revoked_at IS NULL)
     RETURNING id, to_number, body`,
    [agentTokenId, retentionMs],
  );
  const r = res.rows[0];
  return r ? { id: r.id, to: r.to_number, body: r.body } : null;
}

export type ResultOutcome = "applied" | "already" | "rejected" | "revoked";

/**
 * Enregistre un résultat de l'agent. L'écriture tient en une requête, conditionnée au statut
 * courant et à un token non révoqué ; elle efface `body` (ADR 0007). Un résultat ne remet jamais
 * une demande en file (RG-09).
 */
export async function applyResult(
  pool: pg.Pool,
  agentTokenId: string,
  report: ResultReport,
): Promise<ResultOutcome> {
  const updated = await pool.query(
    `UPDATE messages SET
       status = $2::text,
       failure_reason = COALESCE($3::text, failure_reason),
       sent_at = CASE WHEN $2::text = 'SENT' THEN now() ELSE sent_at END,
       delivered_at = CASE WHEN $2::text = 'DELIVERED' THEN now() ELSE delivered_at END,
       body = NULL,
       updated_at = now()
     WHERE id = $1 AND status = ANY($4::text[])
     AND EXISTS (SELECT 1 FROM agent_tokens WHERE id = $5 AND revoked_at IS NULL)`,
    [report.taskId, report.status, report.reason ?? null, resultSources(report.status), agentTokenId],
  );
  if (updated.rowCount) return "applied";

  const token = await pool.query("SELECT 1 FROM agent_tokens WHERE id = $1 AND revoked_at IS NULL", [
    agentTokenId,
  ]);
  if (!token.rowCount) return "revoked";

  const res = await pool.query<ResultState>(
    `SELECT status, sent_at AS "sentAt", delivered_at AS "deliveredAt",
            failure_reason AS "failureReason"
     FROM messages WHERE id = $1`,
    [report.taskId],
  );
  const current = res.rows[0];
  return current && decideResult(current, report) === "already" ? "already" : "rejected";
}

/** Les demandes PENDING plus vieilles que la rétention passent FAILED/EXPIRED et perdent leur texte. */
export async function purgeExpiredBodies(pool: pg.Pool, retentionMs: number): Promise<number> {
  const res = await pool.query(
    `UPDATE messages SET status = 'FAILED', failure_reason = 'EXPIRED', body = NULL, updated_at = now()
     WHERE status = 'PENDING' AND created_at <= now() - $1::double precision * interval '1 millisecond'`,
    [retentionMs],
  );
  return res.rowCount ?? 0;
}

/**
 * PROCESSING sans résultat depuis plus de `afterMs` → UNKNOWN, texte effacé (ADR 0012). Jamais
 * remise en file ni retransmise (RG-09, RG-11) ; un résultat tardif reste accepté.
 */
export async function markUnknownMessages(pool: pg.Pool, afterMs: number): Promise<number> {
  const res = await pool.query(
    `UPDATE messages SET status = 'UNKNOWN', body = NULL, updated_at = now()
     WHERE status = 'PROCESSING' AND updated_at <= now() - $1::double precision * interval '1 millisecond'`,
    [afterMs],
  );
  return res.rowCount ?? 0;
}

export type CreateResult =
  | { kind: "created" | "replayed"; messageId: string }
  | { kind: "conflict" }
  | { kind: "limit"; retryAfterS: number };

export interface DailyQuota {
  limit: number;
  tz: string;
}

// Début du jour local du fuseau $1, en timestamptz (horloge de la base, heure d'été comprise).
const DAY_START = "(date_trunc('day', now() AT TIME ZONE $1::text) AT TIME ZONE $1::text)";

/** Demandes acceptées depuis minuit local, hors expirées sans prise en charge (EXPIRED). */
export async function countDailySent(db: pg.Pool | pg.PoolClient, tz: string): Promise<number> {
  const res = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM messages
     WHERE created_at >= ${DAY_START} AND NOT (status = 'FAILED' AND failure_reason = 'EXPIRED')`,
    [tz],
  );
  return Number(res.rows[0]!.n);
}

/**
 * Insère la demande ; une clé d'idempotence déjà vue renvoie la ligne existante sans consommer de
 * quota (RG-08). Une nouvelle demande au-delà de la limite quotidienne n'est pas créée (RG-12).
 * Contrôle et insertion sont sérialisés par un verrou consultatif pour ne jamais dépasser la limite.
 */
export async function createMessage(
  pool: pg.Pool,
  input: { apiKeyId: string; idempotencyKey: string; to: string; text: string },
  quota: DailyQuota,
): Promise<CreateResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('sms-gw:daily-limit'))");
    const existing = await client.query<{ id: string; to_number: string }>(
      "SELECT id, to_number FROM messages WHERE api_key_id = $1 AND idempotency_key = $2",
      [input.apiKeyId, input.idempotencyKey],
    );
    const row = existing.rows[0];
    let result: CreateResult;
    if (row) {
      result = row.to_number === input.to ? { kind: "replayed", messageId: row.id } : { kind: "conflict" };
    } else if ((await countDailySent(client, quota.tz)) >= quota.limit) {
      const r = await client.query<{ s: string }>(
        `SELECT ceil(extract(epoch FROM
           ((date_trunc('day', now() AT TIME ZONE $1::text) + interval '1 day') AT TIME ZONE $1::text) - now())) AS s`,
        [quota.tz],
      );
      result = { kind: "limit", retryAfterS: Math.max(1, Number(r.rows[0]!.s)) };
    } else {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO messages (to_number, body, idempotency_key, api_key_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [input.to, input.text, input.idempotencyKey, input.apiKeyId],
      );
      result = { kind: "created", messageId: ins.rows[0]!.id };
    }
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
