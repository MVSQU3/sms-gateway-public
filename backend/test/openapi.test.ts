import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { MAX_MESSAGE_LENGTH } from "../src/domain/phone.js";
import { MESSAGE_STATUSES } from "../src/domain/status.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const DOC_PATH = new URL("../../docs/openapi.json", import.meta.url);
type J = { [k: string]: J };
const doc = JSON.parse(readFileSync(DOC_PATH, "utf8")) as J;

const BASE = "/api/v1/messages";
const TO = "+33612345678";
const STATUS_URL = "/api/v1/gateway/status";
const STATUS_OP = `GET ${STATUS_URL}`;
const METHODS = ["get", "post", "put", "patch", "delete"];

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
  await app?.close();
  app = undefined;
});

function start(env: Record<string, string> = { RATE_LIMIT_MAX: "1000" }): FastifyInstance {
  app = (buildApp as (...a: unknown[]) => FastifyInstance)(
    loadConfig({ LOG_LEVEL: "silent", ...env }),
    undefined,
    pool,
  );
  return app;
}

function resolveRef(ref: string): J {
  expect(ref.startsWith("#/"), `$ref non interne : ${ref}`).toBe(true);
  let node: J = doc;
  for (const part of ref.slice(2).split("/")) {
    node = node[part.replace(/~1/g, "/").replace(/~0/g, "~")]!;
  }
  return node;
}

function collectRefs(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => collectRefs(n, out));
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref" && typeof v === "string") out.push(v);
      else collectRefs(v, out);
    }
  }
  return out;
}

function deref(node: J): J {
  return node && node.$ref ? deref(resolveRef(node.$ref as unknown as string)) : node;
}

function documentedOperations(): Map<string, J> {
  const ops = new Map<string, J>();
  for (const [path, item] of Object.entries(doc.paths!)) {
    for (const m of METHODS) {
      if (item[m]) ops.set(`${m.toUpperCase()} ${path}`, item[m]);
    }
  }
  return ops;
}

/** Routes réellement enregistrées, lues dans l'arbre de Fastify (HEAD ignoré). */
function registeredOperations(a: FastifyInstance): string[] {
  const segments: string[] = [];
  const ops: string[] = [];
  for (const line of a.printRoutes({ commonPrefix: false }).split("\n")) {
    const m = /^((?:[│ ] {3})*)[├└]── (\S+) \(([^)]*)\)/.exec(line);
    if (!m) continue;
    const depth = m[1]!.length / 4;
    segments[depth] = m[2]!;
    segments.length = depth + 1;
    const path = segments.join("").replace(/:(\w+)/g, "{$1}");
    for (const method of m[3]!.split(", ")) {
      if (method === "HEAD" || method === "OPTIONS") continue;
      ops.push(`${method} ${path}`);
    }
  }
  return ops;
}

describe("contrat OpenAPI : structure du document", () => {
  it("déclare OpenAPI 3.1", () => {
    expect(String(doc.openapi)).toMatch(/^3\.1/);
  });

  it("résout tous les $ref internes", () => {
    const refs = collectRefs(doc);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(resolveRef(ref), `$ref non résolu : ${ref}`).toBeDefined();
    }
  });

  it("documente toutes les routes enregistrées et rien d'autre", () => {
    const a = start();
    const registered = registeredOperations(a).sort();
    const documented = [...documentedOperations().keys()].sort();
    expect(registered.length).toBeGreaterThan(0);
    expect(documented).toEqual(registered);
  });

  it("l'enum Status de l'OpenAPI correspond exactement à MESSAGE_STATUSES", () => {
    const statusEnum = doc.components!.schemas!.Status!.enum as unknown as string[];
    expect([...statusEnum].sort()).toEqual([...MESSAGE_STATUSES].sort());
  });

  it("le plafond de message de l'OpenAPI est celui du backend", () => {
    const message = doc.paths!["/api/v1/messages"]!.post!.requestBody!.content!["application/json"]!.schema!
      .properties!.message!;
    expect(message.maxLength as unknown as number).toBe(MAX_MESSAGE_LENGTH);
    expect(message.minLength as unknown as number).toBe(1);
  });

  it("l'enum Status de l'OpenAPI contient PROCESSING", () => {
    expect(doc.components!.schemas!.Status!.enum as unknown as string[]).toContain("PROCESSING");
  });

  it("ne renvoie jamais le texte du message dans les schémas documentés", () => {
    const names = Object.keys(doc.components!.schemas!.Message!.properties!);
    expect(names).not.toContain("body");
    expect(names).not.toContain("message");
  });
});

type Observed = Map<string, Set<string>>;

function note(obs: Observed, op: string, status: number): void {
  if (!obs.has(op)) obs.set(op, new Set());
  obs.get(op)!.add(String(status));
}

function schemaOf(op: J | undefined, status: string): J {
  const resp = deref(op!.responses![status]!);
  return deref(resp.content!['application/json']!.schema!);
}

function expectFieldsMatchSchema(body: unknown, schema: J): void {
  const props = Object.keys(schema.properties!).sort();
  const required = [...(schema.required as unknown as string[])].sort();
  expect(Object.keys(body as object).sort()).toEqual(required);
  expect(required).toEqual(props);
}

describe("contrat OpenAPI : statuts et formes réels", () => {
  it("chaque statut documenté est provoqué, et chaque statut obtenu est documenté", async () => {
    const a = start();
    const { key } = await createTestKey(pool);
    const auth = { authorization: `Bearer ${key}` };
    const ops = documentedOperations();
    const obs: Observed = new Map();
    const json = { "content-type": "application/json" };
    const post = (headers: Record<string, string>, payload: unknown) =>
      a.inject({ method: "POST", url: BASE, headers: { ...json, ...headers }, payload: JSON.stringify(payload) });

    // GET /health
    const health = await a.inject({ method: "GET", url: "/health" });
    note(obs, "GET /health", health.statusCode);
    expectFieldsMatchSchema(health.json(), schemaOf(ops.get("GET /health"), "200"));

    // POST /api/v1/messages
    const created = await post({ ...auth, "idempotency-key": "k-doc" }, { to: TO, message: "texte-secret" });
    note(obs, "POST /api/v1/messages", created.statusCode);
    expect(created.statusCode).toBe(202);
    expectFieldsMatchSchema(created.json(), schemaOf(ops.get("POST /api/v1/messages"), "202"));
    note(obs, "POST /api/v1/messages", (await post({ ...auth, "idempotency-key": "k-doc" }, { to: TO, message: "texte-secret" })).statusCode);
    note(obs, "POST /api/v1/messages", (await post({ ...auth, "idempotency-key": "k-bad" }, { to: "0612345678", message: "x" })).statusCode);
    note(obs, "POST /api/v1/messages", (await post({ "idempotency-key": "k-noauth" }, { to: TO, message: "x" })).statusCode);
    note(obs, "POST /api/v1/messages", (await post({ ...auth, "idempotency-key": "k-doc" }, { to: "+33699999999", message: "x" })).statusCode);

    // GET /api/v1/messages
    const list = await a.inject({ method: "GET", url: BASE, headers: auth });
    note(obs, "GET /api/v1/messages", list.statusCode);
    const listBody = list.json() as { items: unknown[] };
    expectFieldsMatchSchema(listBody, schemaOf(ops.get("GET /api/v1/messages"), "200"));
    expect(listBody.items.length).toBe(1);
    const messageSchema = deref(resolveRef("#/components/schemas/Message"));
    for (const item of listBody.items) expectFieldsMatchSchema(item, messageSchema);
    note(obs, "GET /api/v1/messages", (await a.inject({ method: "GET", url: `${BASE}?limit=0`, headers: auth })).statusCode);
    note(obs, "GET /api/v1/messages", (await a.inject({ method: "GET", url: BASE })).statusCode);

    // GET /api/v1/messages/{id}
    const id = (created.json() as { messageId: string }).messageId;
    const one = await a.inject({ method: "GET", url: `${BASE}/${id}`, headers: auth });
    note(obs, "GET /api/v1/messages/{id}", one.statusCode);
    expectFieldsMatchSchema(one.json(), messageSchema);
    note(obs, "GET /api/v1/messages/{id}", (await a.inject({ method: "GET", url: `${BASE}/pas-un-uuid`, headers: auth })).statusCode);
    note(obs, "GET /api/v1/messages/{id}", (await a.inject({ method: "GET", url: `${BASE}/${id}` })).statusCode);
    note(obs, "GET /api/v1/messages/{id}", (await a.inject({ method: "GET", url: `${BASE}/${randomUUID()}`, headers: auth })).statusCode);

    // GET /api/v1/gateway/status
    note(obs, STATUS_OP, (await a.inject({ method: "GET", url: STATUS_URL, headers: auth })).statusCode);
    note(obs, STATUS_OP, (await a.inject({ method: "GET", url: STATUS_URL })).statusCode);

    // 429 : limite basse, une application neuve par opération
    const k2 = await createTestKey(pool, "limitee");
    const h2 = { authorization: `Bearer ${k2.key}` };
    const calls: Array<[string, (x: FastifyInstance) => Promise<{ statusCode: number }>]> = [
      ["POST /api/v1/messages", (x) => post2(x, h2)],
      ["GET /api/v1/messages", (x) => x.inject({ method: "GET", url: BASE, headers: h2 })],
      ["GET /api/v1/messages/{id}", (x) => x.inject({ method: "GET", url: `${BASE}/${id}`, headers: h2 })],
      [STATUS_OP, (x) => x.inject({ method: "GET", url: STATUS_URL, headers: h2 })],
    ];
    for (const [op, call] of calls) {
      await app?.close();
      const limited = start({ RATE_LIMIT_MAX: "1", RATE_LIMIT_WINDOW_MS: "60000" });
      await call(limited);
      note(obs, op, (await call(limited)).statusCode);
    }

    for (const [op, def] of ops) {
      const documented = Object.keys(def.responses!).sort();
      const seen = [...(obs.get(op) ?? [])].sort();
      expect(seen, `statuts réels de ${op}`).toEqual(documented);
    }
  });

  it("documente l'état de la passerelle (200, 401, 429) avec la forme réellement renvoyée", async () => {
    const op = documentedOperations().get(STATUS_OP);
    expect(op, `${STATUS_OP} absente de docs/openapi.json`).toBeDefined();
    expect(Object.keys(op!.responses!).sort()).toEqual(["200", "401", "429"]);

    const schema = schemaOf(op, "200");
    const connected = deref(schema.properties!.connected!);
    expect(connected.type).toBe("boolean");
    // Accepte `type: ["string", "null"]` comme `anyOf`/`oneOf` : les deux sont valides en 3.1.
    const heartbeat = JSON.stringify(deref(schema.properties!.lastHeartbeat!));
    expect(heartbeat).toContain('"string"');
    expect(heartbeat).toContain('"null"');
    expect(heartbeat).toContain('"date-time"');

    const a = start();
    const { key } = await createTestKey(pool);
    const get = () => a.inject({ method: "GET", url: STATUS_URL, headers: { authorization: `Bearer ${key}` } });

    const empty = await get();
    expect(empty.statusCode).toBe(200);
    expectFieldsMatchSchema(empty.json(), schema);
    expect(empty.json()).toEqual({ connected: false, lastHeartbeat: null, dailySent: 0, dailyLimit: 200 });
    expect(deref(schema.properties!.dailySent!).type).toBe("integer");
    expect(deref(schema.properties!.dailyLimit!).type).toBe("integer");

    await pool.query(
      "INSERT INTO agent_tokens (token_hash, label, last_heartbeat_at) VALUES ('hash-doc', 'doc', '2020-01-02T03:04:05.678Z')",
    );
    const seen = await get();
    expect(seen.statusCode).toBe(200);
    expectFieldsMatchSchema(seen.json(), schema);
    expect(seen.json()).toEqual({
      connected: false,
      lastHeartbeat: "2020-01-02T03:04:05.678Z",
      dailySent: 0,
      dailyLimit: 200,
    });
  });

  it("documente le refus 429 DAILY_LIMIT de POST /messages avec Retry-After, tel que réellement renvoyé", async () => {
    const op = documentedOperations().get("POST /api/v1/messages");
    const r429 = JSON.stringify(op!.responses!["429"]);
    expect(r429).toContain("DAILY_LIMIT");
    expect(r429).toContain("Retry-After");

    const a = start({ DAILY_LIMIT: "1" });
    const { key } = await createTestKey(pool);
    const headers = { authorization: `Bearer ${key}` };
    expect((await post2(a, headers)).statusCode).toBe(202);
    const res = await post2(a, headers);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: expect.any(String), code: "DAILY_LIMIT" });
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("renvoie Retry-After (429) et WWW-Authenticate (401) comme documenté", async () => {
    const a = start({ RATE_LIMIT_MAX: "1", RATE_LIMIT_WINDOW_MS: "60000" });
    const { key } = await createTestKey(pool);
    const headers = { authorization: `Bearer ${key}` };
    const r401 = await a.inject({ method: "GET", url: BASE });
    expect(r401.statusCode).toBe(401);
    expect(Object.keys(doc.components!.responses!.Unauthorized!.headers!)).toContain("WWW-Authenticate");
    expect(r401.headers["www-authenticate"]).toBeTruthy();

    await a.inject({ method: "GET", url: BASE, headers });
    const r429 = await a.inject({ method: "GET", url: BASE, headers });
    expect(r429.statusCode).toBe(429);
    expect(Object.keys(doc.components!.responses!.TooManyRequests!.headers!)).toContain("Retry-After");
    expect(Number(r429.headers["retry-after"])).toBeGreaterThan(0);
    expect(r429.json()).toEqual({ error: expect.any(String) });
  });
});

function post2(a: FastifyInstance, headers: Record<string, string>) {
  return a.inject({
    method: "POST",
    url: BASE,
    headers: { "content-type": "application/json", "idempotency-key": randomUUID(), ...headers },
    payload: JSON.stringify({ to: TO, message: "x" }),
  });
}
