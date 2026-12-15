import type pg from "pg";

/** Révoque les clés API actives portant ce libellé ; renvoie le nombre de clés révoquées (0 si aucune). */
export async function revokeApiKeys(pool: pg.Pool, label: string): Promise<number> {
  const res = await pool.query("UPDATE api_keys SET revoked_at = now() WHERE label = $1 AND revoked_at IS NULL", [label]);
  return res.rowCount ?? 0;
}

/** Révoque les tokens agent actifs portant ce libellé ; l'agent connecté est fermé au heartbeat suivant (4003). */
export async function revokeAgentTokens(pool: pg.Pool, label: string): Promise<number> {
  const res = await pool.query("UPDATE agent_tokens SET revoked_at = now() WHERE label = $1 AND revoked_at IS NULL", [label]);
  return res.rowCount ?? 0;
}
