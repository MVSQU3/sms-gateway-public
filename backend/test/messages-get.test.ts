import { Writable } from "node:stream";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool, freshMigratedDatabase, createTestKey, insertApiKey, testDatabaseUrl } from "./helpers/db.js";

const URL_MESSAGES = "/api/v1/messages";
const TO = "+33612345678";
const MARKER = "OTP-424242-secret";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let logs = "";
let testKey: { id: string; key: string } | undefined;

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
  logs = "";
  testKey = undefined;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function start(level = "info"): FastifyInstance {
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  app = (buildApp as (...a: unknown[]) => FastifyInstance)(loadConfig({ LOG_LEVEL: level }), stream, pool);
  return app;
}

/** Clé API réelle du test courant (créée à la demande, vraie clé hachée en base). */
async function currentKey(): Promise<{ id: string; key: string }> {
  testKey ??= await createTestKey(pool, "local");
  return testKey;
}

async function localKeyId(): Promise<string> {
  return (await currentKey()).id;
}

async function get(a: FastifyInstance, id: string) {
  const { key } = await currentKey();
  return a.inject({ method: "GET", url: `${URL_MESSAGES}/${id}`, headers: { authorization: `Bearer ${key}` } });
}

async function insertMessage(
  apiKeyId: string,
  f: { status?: string; sentAt?: string | null; deliveredAt?: string | null; reason?: string | null } = {},
): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO messages (to_number, body, status, failure_reason, sent_at, delivered_at, idempotency_key, api_key_id)
     VALUES ($1, NULL, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [TO, f.status ?? "PENDING", f.reason ?? null, f.sentAt ?? null, f.deliveredAt ?? null, randomUUID(), apiKeyId],
  );
  return r.rows[0]!.id;
}

/** Un vrai 404 applicatif a exactement la forme {error}, pas le 404 par défaut de Fastify. */
function expectApiError(res: { statusCode: number; json(): unknown }, code: number) {
  expect(res.statusCode).toBe(code);
  expect(res.json()).toEqual({ error: expect.any(String) });
}

describe("GET /api/v1/messages/:id : lecture", () => {
  it("renvoie 200 avec les champs du message PENDING de la clé courante", async () => {
    const a = start();
    const id = await insertMessage(await localKeyId());
    const res = await get(a, id);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      messageId: id,
      to: TO,
      status: "PENDING",
      failureReason: null,
      sentAt: null,
      deliveredAt: null,
    });
    expect(Number.isNaN(Date.parse(body.createdAt))).toBe(false);
    expect(Number.isNaN(Date.parse(body.updatedAt))).toBe(false);
  });

  it("renvoie sentAt pour un message SENT, sans deliveredAt", async () => {
    const a = start();
    const id = await insertMessage(await localKeyId(), { status: "SENT", sentAt: "2026-11-25T10:00:00Z" });
    const body = (await get(a, id)).json();
    expect(body.status).toBe("SENT");
    expect(new Date(body.sentAt).toISOString()).toBe("2026-11-25T10:00:00.000Z");
    expect(body.deliveredAt).toBeNull();
    expect(body.failureReason).toBeNull();
  });

  it("renvoie sentAt et deliveredAt pour un message DELIVERED", async () => {
    const a = start();
    const id = await insertMessage(await localKeyId(), {
      status: "DELIVERED",
      sentAt: "2026-11-25T10:00:00Z",
      deliveredAt: "2026-11-25T10:00:05Z",
    });
    const body = (await get(a, id)).json();
    expect(body.status).toBe("DELIVERED");
    expect(new Date(body.sentAt).toISOString()).toBe("2026-11-25T10:00:00.000Z");
    expect(new Date(body.deliveredAt).toISOString()).toBe("2026-11-25T10:00:05.000Z");
  });

  it("renvoie la raison d'échec pour un message FAILED", async () => {
    const a = start();
    const id = await insertMessage(await localKeyId(), { status: "FAILED", reason: "NO_SERVICE" });
    const body = (await get(a, id)).json();
    expect(body.status).toBe("FAILED");
    expect(body.failureReason).toBe("NO_SERVICE");
    expect(body.deliveredAt).toBeNull();
  });

  it("après un POST, le GET renvoie le même messageId au statut PENDING", async () => {
    const a = start();
    const created = await a.inject({
      method: "POST",
      url: URL_MESSAGES,
      headers: {
        "content-type": "application/json",
        "idempotency-key": "k-get",
        authorization: `Bearer ${(await currentKey()).key}`,
      },
      payload: JSON.stringify({ to: TO, message: MARKER }),
    });
    const id = created.json().messageId;
    expect(id).toMatch(UUID_RE);
    const res = await get(a, id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ messageId: id, to: TO, status: "PENDING" });
  });
});

describe("GET /api/v1/messages/:id : erreurs", () => {
  it("renvoie 404 {error} pour un UUID inconnu", async () => {
    const a = start();
    await localKeyId();
    expectApiError(await get(a, randomUUID()), 404);
  });

  it("renvoie 404 {error} pour un message d'une autre clé API", async () => {
    const a = start();
    await localKeyId();
    const other = await insertApiKey(pool, "autre-cle");
    const id = await insertMessage(other);
    expectApiError(await get(a, id), 404);
  });

  it.each([
    ["texte non UUID", "abc"],
    ["UUID tronqué", randomUUID().slice(0, -4)],
    ["UUID suivi de caractères en trop", `${randomUUID()}xyz`],
  ])("renvoie 400 {error} pour %s, sans reprendre la valeur reçue", async (_n, value) => {
    const a = start();
    const res = await get(a, value);
    expectApiError(res, 400);
    expect(res.body).not.toContain(value);
  });
});

describe("GET /api/v1/messages/:id : confidentialité", () => {
  it("n'expose jamais le champ body ni le texte du message dans la réponse", async () => {
    const a = start();
    const key = await localKeyId();
    const r = await pool.query<{ id: string }>(
      `INSERT INTO messages (to_number, body, idempotency_key, api_key_id)
       VALUES ($1, $2, 'k-body', $3) RETURNING id`,
      [TO, MARKER, key],
    );
    const res = await get(a, r.rows[0]!.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).not.toHaveProperty("body");
    expect(res.body).not.toContain(MARKER);
  });

  it("les logs contiennent l'id mais ni le numéro complet ni le texte du message", async () => {
    const a = start("debug");
    const key = await localKeyId();
    const r = await pool.query<{ id: string }>(
      `INSERT INTO messages (to_number, body, idempotency_key, api_key_id)
       VALUES ($1, $2, 'k-log', $3) RETURNING id`,
      [TO, MARKER, key],
    );
    const id = r.rows[0]!.id;
    const res = await get(a, id);
    expect(res.statusCode).toBe(200);
    expect(logs).toContain(id);
    expect(logs).not.toContain(TO);
    expect(logs).not.toContain(MARKER);
  });
});
