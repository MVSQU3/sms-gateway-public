import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const TO = "+33612345678";
const SENTINEL = "SECRET-OTP-123456";

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let base = "";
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

async function serve(env: Record<string, string> = { RATE_LIMIT_MAX: "1000" }): Promise<void> {
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  app = (buildApp as (...a: unknown[]) => FastifyInstance)(loadConfig({ LOG_LEVEL: "debug", ...env }), stream, pool);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  if (!addr || typeof addr === "string") throw new Error("adresse du serveur introuvable");
  base = `http://127.0.0.1:${addr.port}`;
}

function post(headers: Record<string, string>, payload: unknown): Promise<Response> {
  return fetch(`${base}/api/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
}

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

describe("parcours complet sur un vrai serveur HTTP", () => {
  it("enregistre une demande : 202 PENDING sans texte renvoyé", async () => {
    await serve();
    const { key } = await createTestKey(pool);
    const res = await post({ ...bearer(key), "idempotency-key": "k1" }, { to: TO, message: SENTINEL });
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["messageId", "status"]);
    expect(body.status).toBe("PENDING");
  });

  it("rejoue la même Idempotency-Key : même messageId et une seule ligne en base", async () => {
    await serve();
    const { key } = await createTestKey(pool);
    const h = { ...bearer(key), "idempotency-key": "k1" };
    const first = (await (await post(h, { to: TO, message: SENTINEL })).json()) as { messageId: string };
    const replay = await post(h, { to: TO, message: SENTINEL });
    expect(replay.status).toBe(202);
    expect(((await replay.json()) as { messageId: string }).messageId).toBe(first.messageId);
    const rows = await pool.query("SELECT 1 FROM messages");
    expect(rows.rowCount).toBe(1);
  });

  it("refuse (409) la même clé avec un autre destinataire, sans second enregistrement", async () => {
    await serve();
    const { key } = await createTestKey(pool);
    const h = { ...bearer(key), "idempotency-key": "k1" };
    await post(h, { to: TO, message: "a" });
    const res = await post(h, { to: "+33699999999", message: "a" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect((await pool.query("SELECT 1 FROM messages")).rowCount).toBe(1);
  });

  it("consulte une demande : 200, destinataire en clair, aucun champ body ni message", async () => {
    await serve();
    const { key } = await createTestKey(pool);
    const created = (await (await post({ ...bearer(key), "idempotency-key": "k1" }, { to: TO, message: SENTINEL })).json()) as {
      messageId: string;
    };
    const res = await fetch(`${base}/api/v1/messages/${created.messageId}`, { headers: bearer(key) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ messageId: created.messageId, to: TO, status: "PENDING" });
    expect(body).not.toHaveProperty("body");
    expect(body).not.toHaveProperty("message");
    expect(JSON.stringify(body)).not.toContain(SENTINEL);
  });

  it("liste l'historique avec pagination limit/offset et filtre status", async () => {
    await serve();
    const { key } = await createTestKey(pool);
    for (let i = 1; i <= 3; i++) {
      await post({ ...bearer(key), "idempotency-key": `k${i}` }, { to: TO, message: `m${i}` });
    }
    const list = async (qs: string) => {
      const res = await fetch(`${base}/api/v1/messages${qs}`, { headers: bearer(key) });
      expect(res.status).toBe(200);
      return (await res.json()) as { items: Array<{ messageId: string; status: string }>; limit: number; offset: number };
    };
    const all = await list("");
    expect(all.items).toHaveLength(3);
    const page1 = await list("?limit=2&offset=0");
    const page2 = await list("?limit=2&offset=2");
    expect(page1).toMatchObject({ limit: 2, offset: 0 });
    expect(page1.items).toHaveLength(2);
    expect(page2).toMatchObject({ limit: 2, offset: 2 });
    expect(page2.items).toHaveLength(1);
    expect([...page1.items, ...page2.items].map((m) => m.messageId)).toEqual(all.items.map((m) => m.messageId));
    expect((await list("?status=PENDING")).items).toHaveLength(3);
    expect((await list("?status=DELIVERED")).items).toHaveLength(0);
    const bad = await fetch(`${base}/api/v1/messages?limit=0`, { headers: bearer(key) });
    expect(bad.status).toBe(400);
  });

  it("ne montre pas à une clé les messages d'une autre clé (404)", async () => {
    await serve();
    const a = await createTestKey(pool, "a");
    const b = await createTestKey(pool, "b");
    const created = (await (await post({ ...bearer(a.key), "idempotency-key": "k1" }, { to: TO, message: "x" })).json()) as {
      messageId: string;
    };
    const res = await fetch(`${base}/api/v1/messages/${created.messageId}`, { headers: bearer(b.key) });
    expect(res.status).toBe(404);
  });
});

describe("authentification et débit sur un vrai serveur", () => {
  it("renvoie 401 sans clé, avec une mauvaise clé et avec une clé révoquée", async () => {
    await serve();
    const revoked = await createTestKey(pool, "revoquee");
    await pool.query("UPDATE api_keys SET revoked_at = now() WHERE id = $1", [revoked.id]);
    const url = `${base}/api/v1/messages`;
    for (const headers of [{}, bearer("smsgw_inconnue"), bearer(revoked.key)]) {
      const res = await fetch(url, { headers });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBeTruthy();
    }
    const noKeyPost = await post({ "idempotency-key": "k1" }, { to: TO, message: "x" });
    expect(noKeyPost.status).toBe(401);
    expect((await pool.query("SELECT 1 FROM messages")).rowCount).toBe(0);
  });

  it("renvoie 429 avec Retry-After après dépassement de la limite", async () => {
    await serve({ RATE_LIMIT_MAX: "2", RATE_LIMIT_WINDOW_MS: "60000" });
    const { key } = await createTestKey(pool);
    const url = `${base}/api/v1/messages`;
    expect((await fetch(url, { headers: bearer(key) })).status).toBe(200);
    expect((await fetch(url, { headers: bearer(key) })).status).toBe(200);
    const limited = await fetch(url, { headers: bearer(key) });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited.json()).toEqual({ error: expect.any(String) });
  });

  it("garde /health public, même quand la limite est atteinte", async () => {
    await serve({ RATE_LIMIT_MAX: "1", RATE_LIMIT_WINDOW_MS: "60000" });
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "ok" });
    }
  });
});

describe("journaux", () => {
  it("n'écrit jamais le texte du message ni la clé API dans les logs (niveau debug)", async () => {
    await serve();
    const { key } = await createTestKey(pool);
    const h = { ...bearer(key), "idempotency-key": "k1" };
    const created = (await (await post(h, { to: TO, message: SENTINEL })).json()) as { messageId: string };
    await post(h, { to: TO, message: SENTINEL });
    await post({ ...h, "idempotency-key": "k2" }, { to: "pas-un-numero", message: SENTINEL });
    await fetch(`${base}/api/v1/messages/${created.messageId}`, { headers: bearer(key) });
    await fetch(`${base}/api/v1/messages`, { headers: bearer(key) });
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(SENTINEL);
    expect(logs).not.toContain(key);
  });
});
