import { Writable } from "node:stream";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const URL_MESSAGES = "/api/v1/messages";
const TO = "+33612345678";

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
  await app?.close();
  app = undefined;
});

function start(level = "debug"): FastifyInstance {
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  app = (buildApp as (...a: unknown[]) => FastifyInstance)(loadConfig({ LOG_LEVEL: level }), stream, pool);
  return app;
}

type Req = (a: FastifyInstance, headers: Record<string, string>) => Promise<{ statusCode: number; body: string; json(): unknown; headers: Record<string, unknown> }>;

const validPost = JSON.stringify({ to: TO, message: "bonjour" });
const routes: Array<[string, Req]> = [
  [
    "POST /api/v1/messages",
    (a, h) =>
      a.inject({
        method: "POST",
        url: URL_MESSAGES,
        headers: { "content-type": "application/json", "idempotency-key": "k1", ...h },
        payload: validPost,
      }),
  ],
  ["GET /api/v1/messages", (a, h) => a.inject({ method: "GET", url: URL_MESSAGES, headers: h })],
  ["GET /api/v1/messages/:id", (a, h) => a.inject({ method: "GET", url: `${URL_MESSAGES}/${randomUUID()}`, headers: h })],
];

async function revokedKey(): Promise<string> {
  const k = await createTestKey(pool, "revoquee");
  await pool.query("UPDATE api_keys SET revoked_at = now() WHERE id = $1", [k.id]);
  return k.key;
}

describe.each(routes)("%s : authentification", (_name, call) => {
  it("renvoie 401 {error} sans en-tête d'authentification", async () => {
    const a = start();
    const res = await call(a, {});
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: expect.any(String) });
  });

  it("renvoie 401 pour un schéma autre que Bearer", async () => {
    const a = start();
    const { key } = await createTestKey(pool);
    const res = await call(a, { authorization: `Basic ${key}` });
    expect(res.statusCode).toBe(401);
  });

  it("renvoie 401 pour une clé inconnue", async () => {
    const a = start();
    const res = await call(a, { authorization: "Bearer smsgw_inconnue" });
    expect(res.statusCode).toBe(401);
  });

  it("renvoie 401 pour une clé révoquée", async () => {
    const a = start();
    const key = await revokedKey();
    const res = await call(a, { authorization: `Bearer ${key}` });
    expect(res.statusCode).toBe(401);
  });

  it("renvoie le même corps 401 dans tous les cas, sans révéler la cause", async () => {
    const a = start();
    const { key } = await createTestKey(pool);
    const revoked = await revokedKey();
    const bodies = new Set<string>();
    const cases: Record<string, string>[] = [
      {},
      { authorization: `Basic ${key}` },
      { authorization: "Bearer smsgw_inconnue" },
      { authorization: `Bearer ${revoked}` },
    ];
    for (const h of cases) {
      const res = await call(a, h);
      expect(res.statusCode).toBe(401);
      bodies.add(res.body);
    }
    expect(bodies.size).toBe(1);
  });

  it("accepte une clé valide en Authorization: Bearer", async () => {
    const a = start();
    const { key } = await createTestKey(pool);
    const res = await call(a, { authorization: `Bearer ${key}` });
    expect(res.statusCode).not.toBe(401);
  });

  it("accepte une clé valide en X-API-Key", async () => {
    const a = start();
    const { key } = await createTestKey(pool);
    const res = await call(a, { "x-api-key": key });
    expect(res.statusCode).not.toBe(401);
  });

  it("refuse X-API-Key portant une clé révoquée", async () => {
    const a = start();
    const key = await revokedKey();
    const res = await call(a, { "x-api-key": key });
    expect(res.statusCode).toBe(401);
  });
});

describe("authentification : ordre et exposition", () => {
  it("POST sans clé avec corps invalide renvoie 401 et non 400", async () => {
    const a = start();
    const res = await a.inject({
      method: "POST",
      url: URL_MESSAGES,
      headers: { "content-type": "application/json", "idempotency-key": "k1" },
      payload: "{pas du json",
    });
    expect(res.statusCode).toBe(401);
  });

  it("POST sans clé n'enregistre aucun message", async () => {
    const a = start();
    await routes[0]![1](a, {});
    const r = await pool.query("SELECT 1 FROM messages");
    expect(r.rowCount).toBe(0);
  });

  it("GET /health reste ouvert sans clé", async () => {
    const a = start();
    const res = await a.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  // Fastify route sur l'URL décodée : le contrôle ne doit pas dépendre de l'URL brute.
  it.each([
    ["GET", "/%61pi/v1/messages"],
    ["GET", "/api/%761/messages"],
    ["GET", "/api/v1/%6Dessages"],
    ["GET", "/%61pi/v1/messages/00000000-0000-4000-8000-000000000000"],
    ["POST", "/%61pi/v1/messages"],
    ["GET", "/api/v1/inconnue"],
  ])("%s %s sans clé renvoie 401 (pas de contournement par encodage)", async (method, url) => {
    const a = start();
    const res = await a.inject({
      method: method as "GET" | "POST",
      url,
      headers: { "content-type": "application/json", "idempotency-key": "k1" },
      ...(method === "POST" ? { payload: validPost } : {}),
    });
    expect(res.statusCode).toBe(401);
    const r = await pool.query("SELECT 1 FROM messages");
    expect(r.rowCount).toBe(0);
  });

  it("une URL encodée avec une clé valide est authentifiée et répond 200", async () => {
    const a = start();
    const k = await createTestKey(pool);
    const res = await a.inject({
      method: "GET",
      url: "/%61pi/v1/messages",
      headers: { authorization: `Bearer ${k.key}` },
    });
    expect(res.statusCode).toBe(200);
  });

  it("une clé révoquée après usage est refusée dès la requête suivante", async () => {
    const a = start();
    const k = await createTestKey(pool);
    const headers = { authorization: `Bearer ${k.key}` };
    expect((await a.inject({ method: "GET", url: URL_MESSAGES, headers })).statusCode).toBe(200);
    await pool.query("UPDATE api_keys SET revoked_at = now() WHERE id = $1", [k.id]);
    expect((await a.inject({ method: "GET", url: URL_MESSAGES, headers })).statusCode).toBe(401);
  });
});

describe("clés : stockage et journaux", () => {
  it("la base ne contient que l'empreinte, jamais la clé en clair", async () => {
    const { key, id } = await createTestKey(pool);
    const r = await pool.query<{ key_hash: string; label: string | null }>(
      "SELECT key_hash, label FROM api_keys WHERE id = $1",
      [id],
    );
    expect(r.rows[0]!.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.rows[0]!.key_hash).not.toContain(key);
    const all = await pool.query("SELECT * FROM api_keys");
    expect(JSON.stringify(all.rows)).not.toContain(key);
  });

  it("la clé en clair n'apparaît jamais dans les logs (succès, 401, révoquée)", async () => {
    const a = start("debug");
    const ok = await createTestKey(pool);
    const revoked = await revokedKey();
    const unknown = "smsgw_inconnue-secrete-xyz";
    await a.inject({ method: "GET", url: URL_MESSAGES, headers: { authorization: `Bearer ${ok.key}` } });
    await a.inject({ method: "GET", url: URL_MESSAGES, headers: { "x-api-key": ok.key } });
    await a.inject({ method: "GET", url: URL_MESSAGES, headers: { authorization: `Bearer ${unknown}` } });
    await a.inject({ method: "GET", url: URL_MESSAGES, headers: { authorization: `Bearer ${revoked}` } });
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(ok.key);
    expect(logs).not.toContain(revoked);
    expect(logs).not.toContain(unknown);
  });
});
