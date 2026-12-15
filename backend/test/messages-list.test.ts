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

async function list(a: FastifyInstance, query = "") {
  const { key } = await currentKey();
  return a.inject({
    method: "GET",
    url: `${URL_MESSAGES}${query ? `?${query}` : ""}`,
    headers: { authorization: `Bearer ${key}` },
  });
}

/** Clé API réelle du test courant (créée à la demande, vraie clé hachée en base). */
async function currentKey(): Promise<{ id: string; key: string }> {
  testKey ??= await createTestKey(pool, "local");
  return testKey;
}

async function localKeyId(): Promise<string> {
  return (await currentKey()).id;
}

async function insertMessage(
  apiKeyId: string,
  f: { status?: string; createdAt?: string; body?: string | null } = {},
): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO messages (to_number, body, status, idempotency_key, api_key_id, created_at)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now())) RETURNING id`,
    [TO, f.body ?? null, f.status ?? "PENDING", randomUUID(), apiKeyId, f.createdAt ?? null],
  );
  return r.rows[0]!.id;
}

/** n messages espacés d'une minute, du plus ancien au plus récent ; renvoie les ids dans l'ordre d'insertion. */
async function insertMany(apiKeyId: string, n: number, status = "PENDING"): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const t = new Date(Date.UTC(2026, 10, 25, 8, 0, 0) + i * 60_000).toISOString();
    ids.push(await insertMessage(apiKeyId, { status, createdAt: t }));
  }
  return ids;
}

function expectApiError(res: { statusCode: number; json(): unknown }, code: number) {
  expect(res.statusCode).toBe(code);
  expect(res.json()).toEqual({ error: expect.any(String) });
}

const idsOf = (res: { json(): { items: { messageId: string }[] } }) => res.json().items.map((i) => i.messageId);

describe("GET /api/v1/messages : pagination", () => {
  it("renvoie 20 messages par défaut quand il y en a 25, avec limit 20 et offset 0", async () => {
    const a = start();
    await insertMany(await localKeyId(), 25);
    const res = await list(a);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.items).toHaveLength(20);
    expect(body.limit).toBe(20);
    expect(body.offset).toBe(0);
  });

  it("respecte une limit explicite plus petite", async () => {
    const a = start();
    await insertMany(await localKeyId(), 5);
    const res = await list(a, "limit=3");
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(3);
    expect(res.json().limit).toBe(3);
  });

  it("accepte limit=100 (borne haute) et limit=1 (borne basse)", async () => {
    const a = start();
    await insertMany(await localKeyId(), 3);
    const high = await list(a, "limit=100");
    expect(high.statusCode).toBe(200);
    expect(high.json().limit).toBe(100);
    const low = await list(a, "limit=1");
    expect(low.statusCode).toBe(200);
    expect(low.json().items).toHaveLength(1);
  });

  it("la deuxième page prolonge la première sans doublon ni trou", async () => {
    const a = start();
    const inserted = await insertMany(await localKeyId(), 25);
    const p1 = idsOf(await list(a, "limit=10&offset=0"));
    const p2 = idsOf(await list(a, "limit=10&offset=10"));
    const p3 = idsOf(await list(a, "limit=10&offset=20"));
    expect(p1).toHaveLength(10);
    expect(p2).toHaveLength(10);
    expect(p3).toHaveLength(5);
    const all = [...p1, ...p2, ...p3];
    expect(new Set(all).size).toBe(25);
    expect(all).toEqual([...inserted].reverse());
  });

  it("renvoie 200 avec items [] quand il n'y a aucun message", async () => {
    const a = start();
    await localKeyId();
    const res = await list(a);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: [], limit: 20, offset: 0 });
  });

  it("renvoie items [] quand offset dépasse le total", async () => {
    const a = start();
    await insertMany(await localKeyId(), 3);
    const res = await list(a, "offset=50");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ items: [], limit: 20, offset: 50 });
  });
});

describe("GET /api/v1/messages : tri", () => {
  it("trie du plus récent au plus ancien", async () => {
    const a = start();
    const ids = await insertMany(await localKeyId(), 4);
    expect(idsOf(await list(a))).toEqual([...ids].reverse());
  });

  it("départage les created_at identiques par id décroissant", async () => {
    const a = start();
    const key = await localKeyId();
    const same = "2026-11-25T09:00:00Z";
    const ids = [
      await insertMessage(key, { createdAt: same }),
      await insertMessage(key, { createdAt: same }),
      await insertMessage(key, { createdAt: same }),
    ];
    const expected = [...ids].sort().reverse();
    expect(idsOf(await list(a))).toEqual(expected);
  });
});

describe("GET /api/v1/messages : filtres", () => {
  it("filtre par status", async () => {
    const a = start();
    const key = await localKeyId();
    await insertMessage(key, { status: "PENDING" });
    const sent = await insertMessage(key, { status: "SENT" });
    await insertMessage(key, { status: "FAILED" });
    const res = await list(a, "status=SENT");
    expect(res.statusCode).toBe(200);
    expect(idsOf(res)).toEqual([sent]);
    expect(res.json().items[0].status).toBe("SENT");
  });

  it("from est inclus et to est exclu", async () => {
    const a = start();
    const key = await localKeyId();
    await insertMessage(key, { createdAt: "2026-11-25T10:00:00Z" });
    const mid = await insertMessage(key, { createdAt: "2026-11-25T11:00:00Z" });
    await insertMessage(key, { createdAt: "2026-11-25T12:00:00Z" });
    const res = await list(a, "from=2026-11-25T11:00:00Z&to=2026-11-25T12:00:00Z");
    expect(res.statusCode).toBe(200);
    expect(idsOf(res)).toEqual([mid]);
  });

  it("lit une date sans fuseau en UTC, quel que soit le fuseau du serveur", async () => {
    const a = start();
    const key = await localKeyId();
    await insertMessage(key, { createdAt: "2026-11-25T09:59:00Z" });
    const at = await insertMessage(key, { createdAt: "2026-11-25T10:00:00Z" });
    expect(idsOf(await list(a, "from=2026-11-25T10:00"))).toEqual([at]);
    expect(idsOf(await list(a, "from=2026-11-25%2010:00:00"))).toEqual([at]);
    expect(idsOf(await list(a, "from=2026-11-25T11:00:00%2B01:00"))).toEqual([at]);
  });

  it("from seul ne borne que le début, to seul ne borne que la fin", async () => {
    const a = start();
    const key = await localKeyId();
    const old = await insertMessage(key, { createdAt: "2026-11-25T10:00:00Z" });
    const recent = await insertMessage(key, { createdAt: "2026-11-25T12:00:00Z" });
    expect(idsOf(await list(a, "from=2026-11-25T11:00:00Z"))).toEqual([recent]);
    expect(idsOf(await list(a, "to=2026-11-25T11:00:00Z"))).toEqual([old]);
  });

  it("combine status, période et pagination", async () => {
    const a = start();
    const key = await localKeyId();
    await insertMessage(key, { status: "SENT", createdAt: "2026-11-25T09:00:00Z" });
    const s1 = await insertMessage(key, { status: "SENT", createdAt: "2026-11-25T10:00:00Z" });
    const s2 = await insertMessage(key, { status: "SENT", createdAt: "2026-11-25T11:00:00Z" });
    await insertMessage(key, { status: "FAILED", createdAt: "2026-11-25T10:30:00Z" });
    await insertMessage(key, { status: "SENT", createdAt: "2026-11-25T13:00:00Z" });
    const q = "status=SENT&from=2026-11-25T10:00:00Z&to=2026-11-25T12:00:00Z";
    expect(idsOf(await list(a, q))).toEqual([s2, s1]);
    const page = await list(a, `${q}&limit=1&offset=1`);
    expect(idsOf(page)).toEqual([s1]);
  });

  it("exclut les messages d'une autre clé API", async () => {
    const a = start();
    const mine = await insertMessage(await localKeyId());
    await insertMessage(await insertApiKey(pool, "autre-cle"));
    expect(idsOf(await list(a))).toEqual([mine]);
  });
});

describe("GET /api/v1/messages : filtre PROCESSING", () => {
  it("accepte status=PROCESSING et ne renvoie que ces messages", async () => {
    const a = start();
    const key = await localKeyId();
    await insertMessage(key, { status: "PENDING" });
    const processing = await insertMessage(key, { status: "PROCESSING" });
    await insertMessage(key, { status: "SENT" });
    const res = await list(a, "status=PROCESSING");
    expect(res.statusCode).toBe(200);
    expect(idsOf(res)).toEqual([processing]);
    expect(res.json().items[0].status).toBe("PROCESSING");
  });
});

describe("GET /api/v1/messages : vue d'un message", () => {
  it("expose les mêmes champs que GET /:id et rien d'autre", async () => {
    const a = start();
    const id = await insertMessage(await localKeyId(), { status: "SENT" });
    const item = (await list(a)).json().items[0];
    expect(Object.keys(item).sort()).toEqual(
      ["messageId", "to", "status", "failureReason", "createdAt", "updatedAt", "sentAt", "deliveredAt"].sort(),
    );
    const single = (
      await a.inject({
        method: "GET",
        url: `${URL_MESSAGES}/${id}`,
        headers: { authorization: `Bearer ${(await currentKey()).key}` },
      })
    ).json();
    expect(item).toEqual(single);
    expect(item.to).toBe(TO);
  });
});

describe("GET /api/v1/messages : paramètres invalides", () => {
  it.each([
    ["limit=0"],
    ["limit=101"],
    ["limit=abc"],
    ["limit=1.5"],
    ["limit=-1"],
    ["offset=-1"],
    ["offset=1.5"],
    ["offset=abc"],
    ["status=INCONNU"],
    ["status=sent"],
    ["from=pas-une-date"],
    ["to=pas-une-date"],
  ])("renvoie 400 {error} pour %s, sans reprendre la valeur reçue", async (query) => {
    const a = start();
    const res = await list(a, query);
    expectApiError(res, 400);
    const value = query.split("=")[1]!;
    expect(res.body).not.toContain(value);
  });

  it("renvoie 400 {error} quand from est postérieur à to", async () => {
    const a = start();
    expectApiError(await list(a, "from=2026-11-25T12:00:00Z&to=2026-11-25T11:00:00Z"), 400);
  });

  it("renvoie 400 {error} quand from est égal à to", async () => {
    const a = start();
    expectApiError(await list(a, "from=2026-11-25T12:00:00Z&to=2026-11-25T12:00:00Z"), 400);
  });
});

describe("GET /api/v1/messages : confidentialité", () => {
  it("n'expose ni le champ body ni le texte des messages", async () => {
    const a = start();
    await insertMessage(await localKeyId(), { body: MARKER });
    const res = await list(a);
    expect(res.statusCode).toBe(200);
    expect(res.json().items).toHaveLength(1);
    expect(res.json().items[0]).not.toHaveProperty("body");
    expect(res.body).not.toContain(MARKER);
  });

  it("les logs ne contiennent ni le texte des messages ni le numéro en clair", async () => {
    const a = start("debug");
    await insertMessage(await localKeyId(), { body: MARKER });
    const res = await list(a, "limit=5");
    expect(res.statusCode).toBe(200);
    expect(logs).not.toContain(MARKER);
    expect(logs).not.toContain(TO);
  });
});
