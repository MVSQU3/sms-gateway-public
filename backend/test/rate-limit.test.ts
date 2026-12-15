import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const URL_MESSAGES = "/api/v1/messages";
const MAX = 3;
const WINDOW_MS = 60_000;

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let logs = "";

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
  logs = "";
});
afterEach(async () => {
  vi.useRealTimers();
  await app?.close();
  app = undefined;
});

function start(env: Record<string, string> = {}): FastifyInstance {
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  app = (buildApp as (...a: unknown[]) => FastifyInstance)(
    loadConfig({
      LOG_LEVEL: "debug",
      RATE_LIMIT_MAX: String(MAX),
      RATE_LIMIT_WINDOW_MS: String(WINDOW_MS),
      ...env,
    }),
    stream,
    pool,
  );
  return app;
}

function list(a: FastifyInstance, key: string) {
  return a.inject({ method: "GET", url: URL_MESSAGES, headers: { authorization: `Bearer ${key}` } });
}

async function burst(a: FastifyInstance, key: string, n: number): Promise<number[]> {
  const codes: number[] = [];
  for (let i = 0; i < n; i++) codes.push((await list(a, key)).statusCode);
  return codes;
}

describe("limitation du débit", () => {
  it("accepte exactement la limite de requêtes puis renvoie 429 {error} à la suivante", async () => {
    const a = start();
    const { key } = await createTestKey(pool);
    expect(await burst(a, key, MAX)).toEqual(Array(MAX).fill(200));
    const res = await list(a, key);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: expect.any(String) });
  });

  it("le 429 porte un Retry-After entier en secondes, au moins 1 et au plus la fenêtre", async () => {
    const a = start();
    const { key } = await createTestKey(pool);
    await burst(a, key, MAX);
    const res = await list(a, key);
    expect(res.statusCode).toBe(429);
    const ra = String(res.headers["retry-after"]);
    expect(ra).toMatch(/^\d+$/);
    expect(Number(ra)).toBeGreaterThanOrEqual(1);
    expect(Number(ra)).toBeLessThanOrEqual(WINDOW_MS / 1000);
  });

  it("la limite est configurable via RATE_LIMIT_MAX", async () => {
    const a = start({ RATE_LIMIT_MAX: "1" });
    const { key } = await createTestKey(pool);
    expect(await burst(a, key, 2)).toEqual([200, 429]);
  });

  it("s'applique aussi à POST et GET /:id (compteur partagé par clé)", async () => {
    const a = start({ RATE_LIMIT_MAX: "2" });
    const { key } = await createTestKey(pool);
    const h = { authorization: `Bearer ${key}` };
    await a.inject({ method: "GET", url: URL_MESSAGES, headers: h });
    await a.inject({
      method: "POST",
      url: URL_MESSAGES,
      headers: { ...h, "content-type": "application/json", "idempotency-key": "k1" },
      payload: JSON.stringify({ to: "+33612345678", message: "x" }),
    });
    const res = await a.inject({ method: "GET", url: `${URL_MESSAGES}/00000000-0000-4000-8000-000000000000`, headers: h });
    expect(res.statusCode).toBe(429);
  });

  it("deux clés ont des compteurs indépendants", async () => {
    const a = start();
    const k1 = await createTestKey(pool, "a");
    const k2 = await createTestKey(pool, "b");
    await burst(a, k1.key, MAX);
    expect((await list(a, k1.key)).statusCode).toBe(429);
    expect((await list(a, k2.key)).statusCode).toBe(200);
  });

  it("la fenêtre se réinitialise une fois écoulée", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T10:00:00Z"));
    const a = start();
    const { key } = await createTestKey(pool);
    await burst(a, key, MAX);
    expect((await list(a, key)).statusCode).toBe(429);
    vi.setSystemTime(new Date("2026-11-25T10:00:00Z").getTime() + WINDOW_MS + 1);
    expect((await list(a, key)).statusCode).toBe(200);
  });

  it("reste bloquée tant que la fenêtre n'est pas écoulée", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-25T10:00:00Z"));
    const a = start();
    const { key } = await createTestKey(pool);
    await burst(a, key, MAX);
    vi.setSystemTime(new Date("2026-11-25T10:00:00Z").getTime() + WINDOW_MS - 1000);
    expect((await list(a, key)).statusCode).toBe(429);
  });

  it("une clé invalide ne consomme aucun compteur et ne reçoit pas de 429", async () => {
    const a = start();
    const { key } = await createTestKey(pool);
    const codes: number[] = [];
    for (let i = 0; i < MAX + 3; i++) codes.push((await list(a, "smsgw_invalide")).statusCode);
    expect(codes).toEqual(Array(MAX + 3).fill(401));
    expect(await burst(a, key, MAX)).toEqual(Array(MAX).fill(200));
  });

  it("GET /health n'est pas limité", async () => {
    const a = start({ RATE_LIMIT_MAX: "1" });
    for (let i = 0; i < 5; i++) {
      expect((await a.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    }
  });

  it("la clé en clair n'apparaît pas dans les logs lors d'un 429", async () => {
    const a = start();
    const { key } = await createTestKey(pool);
    await burst(a, key, MAX + 1);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(key);
  });
});
