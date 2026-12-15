import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

// Horloge : celle de la base (now() SQL), pas celle de Node. Les created_at sont donc
// calculés relativement à la minuit locale obtenue en SQL.
const TO = "+33612345678";
const TZ = "Europe/Paris";

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let apiKey: { id: string; key: string };

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
  apiKey = await createTestKey(pool);
});
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function start(env: Record<string, string> = {}): FastifyInstance {
  app = buildApp(loadConfig({ LOG_LEVEL: "silent", DAILY_LIMIT_TZ: TZ, ...env }), undefined, pool);
  return app;
}

function post(a: FastifyInstance, key: string, to = TO, auth = apiKey.key) {
  return a.inject({
    method: "POST",
    url: "/api/v1/messages",
    headers: { authorization: `Bearer ${auth}`, "content-type": "application/json", "idempotency-key": key },
    payload: JSON.stringify({ to, message: "texte-secret" }),
  });
}

/** Insère une ligne datée `offsetS` secondes après la minuit locale du jour courant (fuseau tz). */
async function insertAt(
  offsetS: number,
  status = "SENT",
  failureReason: string | null = null,
  tz = TZ,
): Promise<string> {
  const res = await pool.query<{ id: string }>(
    `INSERT INTO messages (to_number, body, status, failure_reason, idempotency_key, api_key_id, created_at, updated_at)
     VALUES ('+33612345678', NULL, $1, $2, $3, $4,
             (date_trunc('day', now() AT TIME ZONE $5) AT TIME ZONE $5) + make_interval(secs => $6),
             (date_trunc('day', now() AT TIME ZONE $5) AT TIME ZONE $5) + make_interval(secs => $6))
     RETURNING id`,
    [status, failureReason, randomUUID(), apiKey.id, tz, offsetS],
  );
  return res.rows[0]!.id;
}

async function count(): Promise<number> {
  return Number((await pool.query<{ n: string }>("SELECT count(*) AS n FROM messages")).rows[0]!.n);
}

async function statusBody(a: FastifyInstance): Promise<Record<string, unknown>> {
  const res = await a.inject({
    method: "GET",
    url: "/api/v1/gateway/status",
    headers: { authorization: `Bearer ${apiKey.key}` },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as Record<string, unknown>;
}

describe("configuration de la limite quotidienne", () => {
  it("vaut 200 messages par jour et Europe/Paris par défaut", () => {
    const c = loadConfig({});
    expect(c.dailyLimit).toBe(200);
    expect(c.dailyLimitTz).toBe("Europe/Paris");
  });

  it("lit DAILY_LIMIT et DAILY_LIMIT_TZ", () => {
    const c = loadConfig({ DAILY_LIMIT: "5", DAILY_LIMIT_TZ: "Asia/Tokyo" });
    expect(c.dailyLimit).toBe(5);
    expect(c.dailyLimitTz).toBe("Asia/Tokyo");
  });

  it("rejette une limite nulle, négative ou non entière", () => {
    for (const v of ["0", "-3", "abc", "1.5"]) {
      expect(() => loadConfig({ DAILY_LIMIT: v }), v).toThrow(/DAILY_LIMIT/);
    }
  });

  it("rejette un fuseau horaire inconnu", () => {
    expect(() => loadConfig({ DAILY_LIMIT_TZ: "Mars/Phobos" })).toThrow(/DAILY_LIMIT_TZ/);
  });
});

describe("POST /api/v1/messages : limite quotidienne", () => {
  it("accepte (202) tant que la limite n'est pas atteinte", async () => {
    const a = start({ DAILY_LIMIT: "2" });
    await insertAt(60);
    const res = await post(a, "k1");
    expect(res.statusCode).toBe(202);
    expect(await count()).toBe(2);
  });

  it("refuse (429 DAILY_LIMIT) à la limite, avec Retry-After, sans créer de ligne ni stocker le texte", async () => {
    const a = start({ DAILY_LIMIT: "2" });
    await insertAt(60);
    await insertAt(120);
    const res = await post(a, "k-over");
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: expect.any(String), code: "DAILY_LIMIT" });
    const retry = Number(res.headers["retry-after"]);
    expect(Number.isInteger(retry)).toBe(true);
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(25 * 3600);
    expect(await count()).toBe(2);
    const bodies = await pool.query("SELECT 1 FROM messages WHERE body IS NOT NULL");
    expect(bodies.rowCount).toBe(0);
    expect(JSON.stringify(res.json())).not.toContain("texte-secret");
  });

  it("Retry-After correspond au nombre de secondes jusqu'à la prochaine minuit locale", async () => {
    const a = start({ DAILY_LIMIT: "1" });
    await insertAt(60);
    const res = await post(a, "k-retry");
    const expected = await pool.query<{ s: string }>(
      `SELECT extract(epoch FROM ((date_trunc('day', now() AT TIME ZONE $1) + interval '1 day') AT TIME ZONE $1) - now()) AS s`,
      [TZ],
    );
    expect(Math.abs(Number(res.headers["retry-after"]) - Number(expected.rows[0]!.s))).toBeLessThanOrEqual(3);
  });

  it("respecte le fuseau configuré pour la minuit locale", async () => {
    // Une ligne datée juste après la minuit de Kiritimati (+14) compte pour ce fuseau,
    // une autre juste avant ne compte pas : le fuseau, pas UTC, décide du « jour ».
    const a = start({ DAILY_LIMIT: "1", DAILY_LIMIT_TZ: "Pacific/Kiritimati" });
    await insertAt(-1, "SENT", null, "Pacific/Kiritimati");
    expect((await post(a, "k-tz-1")).statusCode).toBe(202);
    expect((await post(a, "k-tz-2")).statusCode).toBe(429);
  });

  it("compte tous les statuts (UNKNOWN, FAILED autre qu'EXPIRED, DELIVERED...) et toutes les clés API", async () => {
    const a = start({ DAILY_LIMIT: "4" });
    const other = await createTestKey(pool, "autre");
    await insertAt(10, "UNKNOWN");
    await insertAt(20, "FAILED", "NO_SERVICE");
    await insertAt(30, "DELIVERED");
    await pool.query(
      `INSERT INTO messages (to_number, status, idempotency_key, api_key_id)
       VALUES ('+33699999999', 'PENDING', $1, $2)`,
      [randomUUID(), other.id],
    );
    const res = await post(a, "k-all");
    expect(res.statusCode).toBe(429);
  });

  it("ne compte pas les demandes FAILED/EXPIRED", async () => {
    const a = start({ DAILY_LIMIT: "2" });
    await insertAt(10, "FAILED", "EXPIRED");
    await insertAt(20, "FAILED", "EXPIRED");
    await insertAt(30, "SENT");
    expect((await post(a, "k-exp")).statusCode).toBe(202);
    expect((await post(a, "k-exp2")).statusCode).toBe(429);
  });

  it("ne compte pas 23:59:59 la veille locale mais compte 00:00:00 locale", async () => {
    const a = start({ DAILY_LIMIT: "1" });
    await insertAt(-1);
    expect((await post(a, "k-border-1")).statusCode).toBe(202);
    await pool.query("DELETE FROM messages");
    await insertAt(0);
    expect((await post(a, "k-border-2")).statusCode).toBe(429);
  });

  it("rejoue une demande déjà acceptée (même clé, même numéro) à la limite : 202, même messageId, sans quota", async () => {
    const a = start({ DAILY_LIMIT: "1" });
    const first = await post(a, "k-replay");
    expect(first.statusCode).toBe(202);
    const replay = await post(a, "k-replay");
    expect(replay.statusCode).toBe(202);
    expect((replay.json() as { messageId: string }).messageId).toBe(
      (first.json() as { messageId: string }).messageId,
    );
    expect(await count()).toBe(1);
    expect((await post(a, "k-new")).statusCode).toBe(429);
  });

  it("répond 409 pour la même clé avec un autre numéro, même à la limite", async () => {
    const a = start({ DAILY_LIMIT: "1" });
    expect((await post(a, "k-conflict")).statusCode).toBe(202);
    const res = await post(a, "k-conflict", "+33699999999");
    expect(res.statusCode).toBe(409);
  });

  it("valide la requête avant d'appliquer la limite (400 prioritaire sur 429)", async () => {
    const a = start({ DAILY_LIMIT: "1" });
    await insertAt(60);
    expect((await post(a, "k-bad", "0612345678")).statusCode).toBe(400);
  });

  it("sous concurrence, accepte exactement L demandes et refuse les autres", async () => {
    const L = 3;
    const a = start({ DAILY_LIMIT: String(L) });
    const results = await Promise.all(
      Array.from({ length: L + 5 }, (_, i) => post(a, `k-par-${i}`)),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 202)).toHaveLength(L);
    expect(codes.filter((c) => c === 429)).toHaveLength(5);
    expect(await count()).toBe(L);
  });
});

describe("GET /api/v1/gateway/status : quota du jour", () => {
  it("renvoie dailySent=0 et dailyLimit configurée sans message", async () => {
    const a = start({ DAILY_LIMIT: "7" });
    const body = await statusBody(a);
    expect(body.dailySent).toBe(0);
    expect(body.dailyLimit).toBe(7);
  });

  it("dailySent suit la même définition que le quota (veille, EXPIRED exclus ; UNKNOWN inclus)", async () => {
    const a = start({ DAILY_LIMIT: "50" });
    await insertAt(-1);
    await insertAt(10, "FAILED", "EXPIRED");
    await insertAt(20, "UNKNOWN");
    await insertAt(30, "FAILED", "NO_SERVICE");
    await insertAt(40, "PENDING");
    const body = await statusBody(a);
    expect(body.dailySent).toBe(3);
    expect(Number.isInteger(body.dailySent)).toBe(true);
  });

  it("dailySent n'augmente pas après un refus 429", async () => {
    const a = start({ DAILY_LIMIT: "1" });
    await post(a, "k-s1");
    await post(a, "k-s2");
    expect((await statusBody(a)).dailySent).toBe(1);
  });
});
