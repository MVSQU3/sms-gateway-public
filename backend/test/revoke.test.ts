import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import { createAgentToken } from "../src/agent.js";
import { createApiKey, hashApiKey } from "../src/auth.js";
import { createPool, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

type RevokeModule = {
  revokeApiKeys(pool: pg.Pool, label: string): Promise<number>;
  revokeAgentTokens(pool: pg.Pool, label: string): Promise<number>;
};

async function revoke(): Promise<RevokeModule> {
  return (await import("../src/revoke.js")) as RevokeModule;
}

let pool: pg.Pool;

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
});

async function revokedAt(table: string, id: string): Promise<Date | null> {
  const res = await pool.query<{ revoked_at: Date | null }>(`SELECT revoked_at FROM ${table} WHERE id = $1`, [id]);
  return res.rows[0]!.revoked_at;
}

describe("revokeApiKeys", () => {
  it("révoque les clés actives du libellé et laisse les autres", async () => {
    const { revokeApiKeys } = await revoke();
    const a = await createApiKey(pool, "e2e-m2");
    const b = await createApiKey(pool, "autre");
    expect(await revokeApiKeys(pool, "e2e-m2")).toBe(1);
    expect(await revokedAt("api_keys", a.id)).not.toBeNull();
    expect(await revokedAt("api_keys", b.id)).toBeNull();
  });

  it("est idempotente : déjà révoquée → 0, la date d'origine est conservée", async () => {
    const { revokeApiKeys } = await revoke();
    const a = await createApiKey(pool, "e2e-m2");
    await revokeApiKeys(pool, "e2e-m2");
    const first = await revokedAt("api_keys", a.id);
    expect(await revokeApiKeys(pool, "e2e-m2")).toBe(0);
    expect(await revokedAt("api_keys", a.id)).toEqual(first);
  });

  it("libellé inconnu → 0, rien n'est modifié", async () => {
    const { revokeApiKeys } = await revoke();
    const a = await createApiKey(pool, "e2e-m2");
    expect(await revokeApiKeys(pool, "inconnu")).toBe(0);
    expect(await revokedAt("api_keys", a.id)).toBeNull();
  });

  it("la clé révoquée n'est plus active (empreinte toujours présente)", async () => {
    const { revokeApiKeys } = await revoke();
    const a = await createApiKey(pool, "e2e-m2");
    await revokeApiKeys(pool, "e2e-m2");
    const res = await pool.query(
      "SELECT id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL",
      [hashApiKey(a.key)],
    );
    expect(res.rowCount).toBe(0);
  });
});

describe("revokeAgentTokens", () => {
  it("révoque les tokens agent actifs du libellé et laisse les autres", async () => {
    const { revokeAgentTokens } = await revoke();
    const a = await createAgentToken(pool, "s10e-m2");
    const b = await createAgentToken(pool, "autre");
    expect(await revokeAgentTokens(pool, "s10e-m2")).toBe(1);
    expect(await revokedAt("agent_tokens", a.id)).not.toBeNull();
    expect(await revokedAt("agent_tokens", b.id)).toBeNull();
  });

  it("ne touche pas aux clés API du même libellé", async () => {
    const { revokeAgentTokens } = await revoke();
    const k = await createApiKey(pool, "commun");
    await createAgentToken(pool, "commun");
    await revokeAgentTokens(pool, "commun");
    expect(await revokedAt("api_keys", k.id)).toBeNull();
  });

  it("est idempotente", async () => {
    const { revokeAgentTokens } = await revoke();
    await createAgentToken(pool, "s10e-m2");
    expect(await revokeAgentTokens(pool, "s10e-m2")).toBe(1);
    expect(await revokeAgentTokens(pool, "s10e-m2")).toBe(0);
  });
});
