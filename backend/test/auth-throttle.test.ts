import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { clientBucket } from "../src/rate-limit.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const URL_MESSAGES = "/api/v1/messages";
const MAX = 3;
const WINDOW_MS = 60_000;
const BAD = "smsgw_invalide";
const PROXY = "172.18.0.5";

let pool: pg.Pool;
let app: FastifyInstance | undefined;

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

async function start(env: Record<string, string> = {}): Promise<FastifyInstance> {
  app = buildApp(
    loadConfig({
      LOG_LEVEL: "silent",
      AUTH_FAILURE_MAX: String(MAX),
      RATE_LIMIT_WINDOW_MS: String(WINDOW_MS),
      ...env,
    }),
    undefined,
    pool,
  );
  await app.ready();
  return app;
}

function call(a: FastifyInstance, key?: string, from = "198.51.100.1", forwardedFor?: string) {
  return a.inject({
    method: "GET",
    url: URL_MESSAGES,
    remoteAddress: from,
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
    },
  });
}

async function fail(a: FastifyInstance, n: number, from?: string): Promise<number[]> {
  const codes: number[] = [];
  for (let i = 0; i < n; i++) codes.push((await call(a, BAD, from)).statusCode);
  return codes;
}

describe("frein avant authentification", () => {
  it("après AUTH_FAILURE_MAX échecs, renvoie 429 avec Retry-After sans interroger la base", async () => {
    const a = await start();
    expect(await fail(a, MAX)).toEqual(Array(MAX).fill(401));
    const query = vi.spyOn(pool, "query");
    const res = await call(a, BAD);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: expect.any(String) });
    expect(Number(res.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(Number(res.headers["retry-after"])).toBeLessThanOrEqual(WINDOW_MS / 1000);
    expect(query).not.toHaveBeenCalled();
  });

  it("bloque l'adresse fautive, même avec une clé valide, sans toucher les autres", async () => {
    const a = await start();
    const { key } = await createTestKey(pool);
    await fail(a, MAX);
    expect((await call(a, key)).statusCode).toBe(429);
    expect((await call(a, key, "198.51.100.2")).statusCode).toBe(200);
  });

  it("une requête authentifiée ne consomme rien", async () => {
    const a = await start();
    const { key } = await createTestKey(pool);
    for (let i = 0; i < MAX * 3; i++) expect((await call(a, key)).statusCode).toBe(200);
    expect(await fail(a, MAX)).toEqual(Array(MAX).fill(401));
  });

  it("compte aussi l'absence de clé", async () => {
    const a = await start();
    for (let i = 0; i < MAX; i++) expect((await call(a)).statusCode).toBe(401);
    expect((await call(a)).statusCode).toBe(429);
  });

  it("se libère une fois la fenêtre écoulée", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));
    const a = await start();
    await fail(a, MAX);
    expect((await call(a, BAD)).statusCode).toBe(429);
    vi.setSystemTime(new Date("2026-11-30T10:00:00Z").getTime() + WINDOW_MS + 1);
    expect((await call(a, BAD)).statusCode).toBe(401);
  });

  it("borne aussi les requêtes simultanées", async () => {
    const a = await start();
    const codes = (await Promise.all(Array.from({ length: 10 }, () => call(a, BAD)))).map((r) => r.statusCode);
    expect(codes.filter((c) => c === 401)).toHaveLength(MAX);
    expect(codes.filter((c) => c === 429)).toHaveLength(10 - MAX);
  });

  it("une panne de la base ne compte pas comme un échec", async () => {
    const a = await start();
    const { key } = await createTestKey(pool);
    const query = vi.spyOn(pool, "query").mockImplementation(() => Promise.reject(new Error("base absente")));
    for (let i = 0; i < MAX + 2; i++) expect((await call(a, key)).statusCode).toBe(500);
    query.mockRestore();
    expect((await call(a, key)).statusCode).toBe(200);
  });

  it("s'applique au token de l'agent sur /agent/ws", async () => {
    const a = await start();
    const agent = () =>
      a.inject({
        method: "GET",
        url: "/agent/ws",
        remoteAddress: "198.51.100.1",
        headers: { authorization: "Bearer smsgw_agent_invalide" },
      });
    for (let i = 0; i < MAX; i++) expect((await agent()).statusCode).toBe(401);
    expect((await agent()).statusCode).toBe(429);
    expect((await call(a, BAD)).statusCode).toBe(429);
  });

  it("GET /health n'est jamais freiné", async () => {
    const a = await start();
    await fail(a, MAX + 1);
    const res = await a.inject({ method: "GET", url: "/health", remoteAddress: "198.51.100.1" });
    expect(res.statusCode).toBe(200);
  });
});

describe("adresse cliente derrière un proxy (TRUST_PROXY)", () => {
  it("sans TRUST_PROXY, X-Forwarded-For ne permet pas d'échapper au frein", async () => {
    const a = await start();
    for (let i = 0; i < MAX; i++) await call(a, BAD, PROXY, `203.0.113.${i}`);
    expect((await call(a, BAD, PROXY, "203.0.113.99")).statusCode).toBe(429);
  });

  it("avec un proxy de confiance, chaque client a son compteur", async () => {
    const a = await start({ TRUST_PROXY: "uniquelocal" });
    for (let i = 0; i < MAX; i++) await call(a, BAD, PROXY, "203.0.113.1");
    expect((await call(a, BAD, PROXY, "203.0.113.1")).statusCode).toBe(429);
    expect((await call(a, BAD, PROXY, "203.0.113.2")).statusCode).toBe(401);
  });

  it("seule l'adresse ajoutée par le proxy compte, pas celles annoncées par le client", async () => {
    const a = await start({ TRUST_PROXY: "uniquelocal" });
    for (let i = 0; i < MAX; i++) await call(a, BAD, PROXY, `192.0.2.${i}, 203.0.113.1`);
    expect((await call(a, BAD, PROXY, "192.0.2.99, 203.0.113.1")).statusCode).toBe(429);
  });

  it("ignore X-Forwarded-For venant d'une adresse publique", async () => {
    const a = await start({ TRUST_PROXY: "uniquelocal" });
    for (let i = 0; i < MAX; i++) await call(a, BAD, "198.51.100.7", `203.0.113.${i}`);
    expect((await call(a, BAD, "198.51.100.7", "203.0.113.99")).statusCode).toBe(429);
  });
});

describe("clientBucket", () => {
  it("garde une adresse IPv4, y compris sous forme IPv6", () => {
    expect(clientBucket("203.0.113.1")).toBe("203.0.113.1");
    expect(clientBucket("::ffff:203.0.113.1")).toBe("::ffff:203.0.113.1");
  });

  it("regroupe les adresses IPv6 par préfixe /64", () => {
    expect(clientBucket("2001:db8:1:2:aaaa::1")).toBe(clientBucket("2001:0db8:0001:0002:ffff:ffff:ffff:ffff"));
    expect(clientBucket("2001:db8::1")).toBe(clientBucket("2001:db8:0:0:1:2:3:4"));
    expect(clientBucket("2001:db8:1:2::1")).not.toBe(clientBucket("2001:db8:1:3::1"));
  });
});

describe("configuration du frein", () => {
  it("vaut 60 échecs par défaut, sans proxy de confiance", () => {
    expect(loadConfig({}).authFailureMax).toBe(60);
    expect(loadConfig({}).trustProxy).toBeUndefined();
    expect(loadConfig({ TRUST_PROXY: "  " }).trustProxy).toBeUndefined();
    expect(loadConfig({ TRUST_PROXY: "uniquelocal" }).trustProxy).toBe("uniquelocal");
  });

  it("refuse un AUTH_FAILURE_MAX invalide", () => {
    expect(() => loadConfig({ AUTH_FAILURE_MAX: "0" })).toThrow(/AUTH_FAILURE_MAX/);
  });
});
