import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { applyResult, claimNextMessage, markUnknownMessages } from "../src/repo/messages.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const MIN_S = 60;
const AFTER_MS = 600_000;
const WAIT_MS = 2000;
const QUIET_MS = 200;

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let apiKey: { id: string; key: string };
let agentTokenId = "";

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
  apiKey = await createTestKey(pool);
  const t = await pool.query<{ id: string }>(
    "INSERT INTO agent_tokens (token_hash, label) VALUES ($1, 'agent') RETURNING id",
    [randomUUID()],
  );
  agentTokenId = t.rows[0]!.id;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.useRealTimers();
});

async function insertMessage(status: string, ageS: number, body: string | null = "contenu"): Promise<string> {
  const res = await pool.query<{ id: string }>(
    `INSERT INTO messages (to_number, body, status, idempotency_key, api_key_id, created_at, updated_at)
     VALUES ('+33612345678', $1, $2, $3, $4,
             now() - make_interval(secs => $5), now() - make_interval(secs => $5))
     RETURNING id`,
    [body, status, randomUUID(), apiKey.id, ageS],
  );
  return res.rows[0]!.id;
}

interface Row {
  status: string;
  body: string | null;
  failure_reason: string | null;
  updated_at: Date;
}
async function row(id: string): Promise<Row> {
  return (await pool.query<Row>("SELECT * FROM messages WHERE id = $1", [id])).rows[0]!;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitStatus(id: string, status: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while ((await row(id)).status !== status) {
    if (Date.now() > deadline) throw new Error(`timeout : le statut ${status} n'a pas été atteint`);
    await sleep(10);
  }
}

function build(): FastifyInstance {
  app = buildApp(
    loadConfig({ LOG_LEVEL: "silent", UNKNOWN_AFTER_MS: String(AFTER_MS) }),
    undefined,
    pool,
  );
  return app;
}

describe("markUnknownMessages", () => {
  it("passe un PROCESSING sans résultat depuis plus de 10 min en UNKNOWN, efface le contenu et date la mise à jour", async () => {
    const id = await insertMessage("PROCESSING", 11 * MIN_S);
    const before = await row(id);
    expect(await markUnknownMessages(pool, AFTER_MS)).toBe(1);
    const after = await row(id);
    expect(after.status).toBe("UNKNOWN");
    expect(after.body).toBeNull();
    expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
  });

  it("renvoie le nombre de demandes basculées, puis 0 au passage suivant", async () => {
    await insertMessage("PROCESSING", 20 * MIN_S);
    await insertMessage("PROCESSING", 30 * MIN_S);
    await insertMessage("PROCESSING", 0);
    expect(await markUnknownMessages(pool, AFTER_MS)).toBe(2);
    expect(await markUnknownMessages(pool, AFTER_MS)).toBe(0);
  });

  it("ne touche pas un PROCESSING encore dans le délai", async () => {
    const id = await insertMessage("PROCESSING", 9 * MIN_S);
    const before = await row(id);
    expect(await markUnknownMessages(pool, AFTER_MS)).toBe(0);
    expect(await row(id)).toEqual(before);
  });

  it.each(["PENDING", "SENT", "DELIVERED", "FAILED"])(
    "ne touche pas une demande ancienne au statut %s",
    async (status) => {
      const id = await insertMessage(status, 48 * 3600);
      const before = await row(id);
      expect(await markUnknownMessages(pool, AFTER_MS)).toBe(0);
      expect(await row(id)).toEqual(before);
    },
  );

  it("ne reprend pas un UNKNOWN : claimNextMessage ne le réserve jamais", async () => {
    const id = await insertMessage("PROCESSING", 20 * MIN_S);
    await markUnknownMessages(pool, AFTER_MS);
    expect(await claimNextMessage(pool, agentTokenId, 24 * 3600 * 1000)).toBeNull();
    expect((await row(id)).status).toBe("UNKNOWN");
  });
});

describe("résultats tardifs sur un UNKNOWN", () => {
  const unknown = () => insertMessage("UNKNOWN", 30 * MIN_S, null);

  it.each(["SENT", "DELIVERED"] as const)("un résultat %s est appliqué et remplace UNKNOWN", async (status) => {
    const id = await unknown();
    expect(await applyResult(pool, agentTokenId, { taskId: id, status })).toBe("applied");
    const r = await row(id);
    expect(r.status).toBe(status);
    expect(r.body).toBeNull();
  });

  it("un résultat FAILED est appliqué avec son motif", async () => {
    const id = await unknown();
    expect(await applyResult(pool, agentTokenId, { taskId: id, status: "FAILED", reason: "RADIO_OFF" })).toBe(
      "applied",
    );
    const r = await row(id);
    expect(r.status).toBe("FAILED");
    expect(r.failure_reason).toBe("RADIO_OFF");
  });

  it("un doublon du même résultat est réacquitté « already » sans changer le statut", async () => {
    const id = await unknown();
    await applyResult(pool, agentTokenId, { taskId: id, status: "SENT" });
    expect(await applyResult(pool, agentTokenId, { taskId: id, status: "SENT" })).toBe("already");
    expect((await row(id)).status).toBe("SENT");
  });
});

describe("API et UNKNOWN", () => {
  const auth = () => ({ authorization: `Bearer ${apiKey.key}` });

  it("GET /messages/:id renvoie le statut UNKNOWN sans contenu", async () => {
    const id = await insertMessage("UNKNOWN", 30 * MIN_S, null);
    const res = await build().inject({ method: "GET", url: `/api/v1/messages/${id}`, headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("UNKNOWN");
    expect(res.json()).not.toHaveProperty("body");
  });

  it("la liste accepte ?status=UNKNOWN et ne renvoie que ces demandes", async () => {
    const id = await insertMessage("UNKNOWN", 30 * MIN_S, null);
    await insertMessage("SENT", 30 * MIN_S, null);
    const res = await build().inject({ method: "GET", url: "/api/v1/messages?status=UNKNOWN", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().items.map((i: { messageId: string }) => i.messageId)).toEqual([id]);
  });
});

describe("balayage automatique des UNKNOWN", () => {
  it("ne se lance pas sans écoute (app.inject seul), puis se lance quand le serveur écoute", async () => {
    const id = await insertMessage("PROCESSING", 20 * MIN_S);
    const a = build();
    expect((await a.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    await sleep(QUIET_MS);
    expect((await row(id)).status).toBe("PROCESSING");
    await a.listen({ port: 0, host: "127.0.0.1" });
    await waitStatus(id, "UNKNOWN");
    expect((await row(id)).body).toBeNull();
  });

  it("se relance toutes les 60 s et s'arrête à la fermeture de l'application", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const first = await insertMessage("PROCESSING", 20 * MIN_S);
    await build().listen({ port: 0, host: "127.0.0.1" });
    await waitStatus(first, "UNKNOWN");

    const second = await insertMessage("PROCESSING", 20 * MIN_S);
    await vi.advanceTimersByTimeAsync(59_999);
    await sleep(QUIET_MS);
    expect((await row(second)).status).toBe("PROCESSING");
    await vi.advanceTimersByTimeAsync(1);
    await waitStatus(second, "UNKNOWN");

    await app!.close();
    const third = await insertMessage("PROCESSING", 20 * MIN_S);
    await vi.advanceTimersByTimeAsync(120_000);
    await sleep(QUIET_MS);
    expect((await row(third)).status).toBe("PROCESSING");
  });
});
