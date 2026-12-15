import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const URL_MESSAGES = "/api/v1/messages";
const TO = "+33612345678";
const MARKER = "OTP-424242-secret";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let logs = "";
let testKey: Promise<{ id: string; key: string }> | undefined;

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
  // Le 3e paramètre (pool) est à ajouter par l'implémentation.
  app = (buildApp as (...a: unknown[]) => FastifyInstance)(loadConfig({ LOG_LEVEL: level }), stream, pool);
  return app;
}

async function count(): Promise<number> {
  const r = await pool.query<{ c: string }>("SELECT COUNT(*) AS c FROM messages");
  return Number(r.rows[0]!.c);
}

async function bearer(): Promise<string> {
  testKey ??= createTestKey(pool, "local");
  return `Bearer ${(await testKey).key}`;
}

async function post(
  a: FastifyInstance,
  payload: unknown,
  headers: Record<string, string> = { "idempotency-key": "k1" },
) {
  return a.inject({
    method: "POST",
    url: URL_MESSAGES,
    headers: { "content-type": "application/json", authorization: await bearer(), ...headers },
    payload: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
}

describe("POST /api/v1/messages : création", () => {
  it("accepte un message valide avec 202, un messageId uuid et le statut PENDING", async () => {
    const a = start();
    const res = await post(a, { to: TO, message: "Bonjour" });
    expect(res.statusCode).toBe(202);
    const body = res.json();
    expect(body.messageId).toMatch(UUID_RE);
    expect(body.status).toBe("PENDING");
  });

  it("enregistre le message en base avec numéro, texte, statut PENDING et clé d'idempotence", async () => {
    const a = start();
    const res = await post(a, { to: TO, message: "Bonjour" }, { "idempotency-key": "cle-abc" });
    const rows = await pool.query(
      "SELECT id, to_number, body, status, idempotency_key FROM messages",
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]).toMatchObject({
      id: res.json().messageId,
      to_number: TO,
      body: "Bonjour",
      status: "PENDING",
      idempotency_key: "cle-abc",
    });
  });
});

describe("POST /api/v1/messages : idempotence", () => {
  it("rejouer la même clé avec le même numéro renvoie 202 et le même messageId sans doublon", async () => {
    const a = start();
    const first = await post(a, { to: TO, message: "Bonjour" });
    const second = await post(a, { to: TO, message: "Bonjour" });
    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(202);
    expect(second.json().messageId).toBe(first.json().messageId);
    expect(await count()).toBe(1);
  });

  it("deux requêtes concurrentes avec la même clé créent une seule ligne et le même messageId", async () => {
    const a = start();
    const [r1, r2] = await Promise.all([
      post(a, { to: TO, message: "Bonjour" }),
      post(a, { to: TO, message: "Bonjour" }),
    ]);
    expect(r1.statusCode).toBe(202);
    expect(r2.statusCode).toBe(202);
    expect(r1.json().messageId).toBe(r2.json().messageId);
    expect(await count()).toBe(1);
  });

  it("la même clé avec un autre numéro est refusée en 409 sans nouvelle ligne", async () => {
    const a = start();
    await post(a, { to: TO, message: "Bonjour" });
    const res = await post(a, { to: "+33699999999", message: "Bonjour" });
    expect(res.statusCode).toBe(409);
    expect(await count()).toBe(1);
  });

  it("des clés différentes créent des messages distincts", async () => {
    const a = start();
    const r1 = await post(a, { to: TO, message: "A" }, { "idempotency-key": "k1" });
    const r2 = await post(a, { to: TO, message: "A" }, { "idempotency-key": "k2" });
    expect(r1.json().messageId).not.toBe(r2.json().messageId);
    expect(await count()).toBe(2);
  });
});

describe("POST /api/v1/messages : validation (400, aucune écriture)", () => {
  const cases: Array<[string, unknown]> = [
    ["numéro sans le +", { to: "33612345678", message: "x" }],
    ["numéro trop court (7 chiffres)", { to: "+1234567", message: "x" }],
    ["numéro trop long (16 chiffres)", { to: "+1234567890123456", message: "x" }],
    ["numéro commençant par 0 après le +", { to: "+0612345678", message: "x" }],
    ["numéro avec des lettres", { to: "+33abc45678", message: "x" }],
    ["message vide", { to: TO, message: "" }],
    ["message composé d'espaces", { to: TO, message: "   \n\t " }],
    ["message de 1601 caractères (plafond de l'agent : 1600)", { to: TO, message: "a".repeat(1601) }],
    ["champ to absent", { message: "x" }],
    ["champ message absent", { to: TO }],
    ["to non chaîne", { to: 33612345678, message: "x" }],
    ["message non chaîne", { to: TO, message: 1234 }],
    ["corps JSON null", "null"],
    ["corps tableau", "[]"],
  ];
  it.each(cases)("refuse : %s", async (_name, payload) => {
    const a = start();
    const res = await post(a, payload);
    expect(res.statusCode).toBe(400);
    expect(await count()).toBe(0);
  });

  it("accepte un message de 1600 caractères (202, enregistré en entier)", async () => {
    const a = start();
    const text = "a".repeat(1600);
    const res = await post(a, { to: TO, message: text });
    expect(res.statusCode).toBe(202);
    const row = await pool.query<{ body: string }>("SELECT body FROM messages");
    expect(row.rows[0]!.body).toBe(text);
  });

  it("un message trop long est refusé en 400 sans reprendre le texte dans la réponse ni les journaux", async () => {
    const a = start();
    const res = await post(a, { to: TO, message: MARKER + "a".repeat(1700) });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain(MARKER);
    expect(logs).not.toContain(MARKER);
    expect(await count()).toBe(0);
  });

  it("refuse un corps absent", async () => {
    const a = start();
    const res = await a.inject({
      method: "POST",
      url: URL_MESSAGES,
      headers: { "idempotency-key": "k1", authorization: await bearer() },
    });
    expect(res.statusCode).toBe(400);
    expect(await count()).toBe(0);
  });

  it("refuse un JSON mal formé", async () => {
    const a = start();
    const res = await post(a, '{"to": "+33612345678", "message": ');
    expect(res.statusCode).toBe(400);
    expect(await count()).toBe(0);
  });

  it("refuse une requête sans en-tête Idempotency-Key", async () => {
    const a = start();
    const res = await post(a, { to: TO, message: "x" }, {});
    expect(res.statusCode).toBe(400);
    expect(await count()).toBe(0);
  });

  it("refuse un en-tête Idempotency-Key vide", async () => {
    const a = start();
    const res = await post(a, { to: TO, message: "x" }, { "idempotency-key": "" });
    expect(res.statusCode).toBe(400);
    expect(await count()).toBe(0);
  });

  it("refuse un en-tête Idempotency-Key de plus de 255 caractères", async () => {
    const a = start();
    const res = await post(a, { to: TO, message: "x" }, { "idempotency-key": "a".repeat(256) });
    expect(res.statusCode).toBe(400);
    expect(await count()).toBe(0);
  });

  it("accepte un en-tête Idempotency-Key de 255 caractères", async () => {
    const a = start();
    const res = await post(a, { to: TO, message: "x" }, { "idempotency-key": "a".repeat(255) });
    expect(res.statusCode).toBe(202);
  });

  it("accepte un numéro de 8 et de 15 chiffres", async () => {
    const a = start();
    const r1 = await post(a, { to: "+12345678", message: "x" }, { "idempotency-key": "k8" });
    const r2 = await post(a, { to: "+123456789012345", message: "x" }, { "idempotency-key": "k15" });
    expect(r1.statusCode).toBe(202);
    expect(r2.statusCode).toBe(202);
  });
});

describe("POST /api/v1/messages : confidentialité", () => {
  it("les réponses 400 et 409 ne contiennent jamais le texte du message", async () => {
    const a = start();
    const bad = await post(a, { to: "invalide", message: MARKER });
    const malformed = await post(a, `{"to": "+33612345678", "message": "${MARKER}`);
    await post(a, { to: TO, message: MARKER });
    const conflict = await post(a, { to: "+33699999999", message: MARKER });
    expect(bad.statusCode).toBe(400);
    expect(malformed.statusCode).toBe(400);
    expect(conflict.statusCode).toBe(409);
    for (const r of [bad, malformed, conflict]) {
      expect(r.body).not.toContain(MARKER);
    }
  });

  describe.each(["debug", "trace"])("journaux (LOG_LEVEL=%s)", (level) => {
    it("ne contiennent ni le texte du message ni le numéro complet, sur succès, 400 et 409", async () => {
      const a = start(level);
      const ok = await post(a, { to: TO, message: MARKER });
      const bad = await post(a, { to: "+0612345678", message: MARKER });
      const malformed = await post(a, `{"to": "${TO}", "message": "${MARKER}`);
      const conflict = await post(a, { to: "+33699999999", message: MARKER });
      expect(ok.statusCode).toBe(202);
      expect(bad.statusCode).toBe(400);
      expect(malformed.statusCode).toBe(400);
      expect(conflict.statusCode).toBe(409);
      expect(logs.length).toBeGreaterThan(0);
      expect(logs).not.toContain(MARKER);
      expect(logs).not.toContain(TO);
      expect(logs).not.toContain("+33699999999");
    });
  });
});

describe("/health sans pool", () => {
  it("répond 200 quand l'application est construite sans pool", async () => {
    app = buildApp(loadConfig({}));
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });
});
