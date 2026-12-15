import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { purgeExpiredBodies } from "../src/repo/messages.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const HOUR_S = 3600;
const RETENTION_MS = HOUR_S * 1000;
const WAIT_MS = 2000;
const QUIET_MS = 200;

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let apiKeyId = "";

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
  apiKeyId = (await createTestKey(pool)).id;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.useRealTimers();
});

async function insertMessage(status: string, ageS: number): Promise<string> {
  const res = await pool.query<{ id: string }>(
    `INSERT INTO messages (to_number, body, status, idempotency_key, api_key_id, created_at, updated_at)
     VALUES ('+33612345678', 'contenu', $1, $2, $3,
             now() - make_interval(secs => $4), now() - make_interval(secs => $4))
     RETURNING id`,
    [status, randomUUID(), apiKeyId, ageS],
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
  const r = await pool.query<Row>("SELECT * FROM messages WHERE id = $1", [id]);
  return r.rows[0]!;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitExpired(id: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while ((await row(id)).status !== "FAILED") {
    if (Date.now() > deadline) throw new Error("timeout : la demande expirée n'a pas été purgée");
    await sleep(10);
  }
}

function build(): FastifyInstance {
  app = buildApp(
    loadConfig({ LOG_LEVEL: "silent", BODY_RETENTION_MS: String(RETENTION_MS) }),
    undefined,
    pool,
  );
  return app;
}

describe("purgeExpiredBodies", () => {
  it("passe une demande PENDING expirée en FAILED / EXPIRED, efface le contenu et date la mise à jour", async () => {
    const id = await insertMessage("PENDING", 2 * HOUR_S);
    const before = await row(id);
    expect(await purgeExpiredBodies(pool, RETENTION_MS)).toBe(1);
    const after = await row(id);
    expect(after.status).toBe("FAILED");
    expect(after.failure_reason).toBe("EXPIRED");
    expect(after.body).toBeNull();
    expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    expect(Math.abs(Date.now() - after.updated_at.getTime())).toBeLessThan(10_000);
  });

  it("renvoie le nombre de demandes expirées, puis 0 au passage suivant", async () => {
    await insertMessage("PENDING", 2 * HOUR_S);
    await insertMessage("PENDING", 3 * HOUR_S);
    await insertMessage("PENDING", 0);
    expect(await purgeExpiredBodies(pool, RETENTION_MS)).toBe(2);
    expect(await purgeExpiredBodies(pool, RETENTION_MS)).toBe(0);
  });

  it("ne touche pas une demande PENDING encore dans la rétention", async () => {
    const id = await insertMessage("PENDING", HOUR_S - 60);
    const before = await row(id);
    expect(await purgeExpiredBodies(pool, RETENTION_MS)).toBe(0);
    expect(await row(id)).toEqual(before);
  });

  it.each(["PROCESSING", "SENT", "DELIVERED", "FAILED"])(
    "ne touche pas une demande ancienne au statut %s",
    async (status) => {
      const id = await insertMessage(status, 48 * HOUR_S);
      const before = await row(id);
      expect(await purgeExpiredBodies(pool, RETENTION_MS)).toBe(0);
      expect(await row(id)).toEqual(before);
    },
  );
});

describe("purge automatique du serveur", () => {
  it("ne se lance pas sans écoute (app.inject seul), puis se lance quand le serveur écoute", async () => {
    const id = await insertMessage("PENDING", 2 * HOUR_S);
    const a = build();
    expect((await a.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    await sleep(QUIET_MS);
    expect((await row(id)).status).toBe("PENDING");
    await a.listen({ port: 0, host: "127.0.0.1" });
    await waitExpired(id);
    expect((await row(id)).failure_reason).toBe("EXPIRED");
    expect((await row(id)).body).toBeNull();
  });

  it("se relance toutes les 60 s et s'arrête à la fermeture de l'application", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const first = await insertMessage("PENDING", 2 * HOUR_S);
    await build().listen({ port: 0, host: "127.0.0.1" });
    await waitExpired(first);

    const second = await insertMessage("PENDING", 2 * HOUR_S);
    await vi.advanceTimersByTimeAsync(59_999);
    await sleep(QUIET_MS);
    expect((await row(second)).status).toBe("PENDING");
    await vi.advanceTimersByTimeAsync(1);
    await waitExpired(second);

    await app!.close();
    const third = await insertMessage("PENDING", 2 * HOUR_S);
    await vi.advanceTimersByTimeAsync(120_000);
    await sleep(QUIET_MS);
    expect((await row(third)).status).toBe("PENDING");
  });
});
