import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createAgentToken } from "../src/agent.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const WAIT_MS = 2000;
/** Délai borné laissé à une trame indésirable pour arriver. */
const QUIET_MS = 200;
const HOUR_S = 3600;

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let logs = "";
let port = 0;
let apiKey: { id: string; key: string };
const sockets: WebSocket[] = [];

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
  apiKey = await createTestKey(pool);
  logs = "";
});
afterEach(async () => {
  for (const s of sockets) s.terminate();
  sockets.length = 0;
  await app?.close();
  app = undefined;
});

// Heartbeat attendu long (défaut) : pas de fermeture pour silence, les heartbeats sont envoyés à la demande.
async function start(env: Record<string, string> = {}): Promise<FastifyInstance> {
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  app = buildApp(loadConfig({ LOG_LEVEL: "debug", ...env }), stream, pool);
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as { port: number }).port;
  return app;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`timeout : ${what}`);
    await sleep(10);
  }
}

interface Task {
  v: number;
  type: string;
  taskId: string;
  messageId: string;
  to: string;
  body: string;
}

interface Agent {
  ws: WebSocket;
  frames: Task[];
  closeCode: number | undefined;
  ids(): string[];
  heartbeat(): void;
  receive(messageId: string): Promise<Task>;
  closed(): Promise<number>;
}

/** Les trames sont collectées dès la création du socket : aucune ne peut être manquée. */
async function connectAgent(token: string): Promise<Agent> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/agent/ws`, {
    headers: { authorization: `Bearer ${token}` },
  });
  sockets.push(ws);
  const agent: Agent = {
    ws,
    frames: [],
    closeCode: undefined,
    ids: () => agent.frames.map((f) => f.messageId),
    heartbeat: () => ws.send(JSON.stringify({ v: 1, type: "heartbeat" })),
    async receive(messageId) {
      await waitFor(() => agent.ids().includes(messageId), `trame task de ${messageId}`);
      return agent.frames.find((f) => f.messageId === messageId)!;
    },
    async closed() {
      await waitFor(() => agent.closeCode !== undefined, "fermeture");
      return agent.closeCode!;
    },
  };
  ws.on("message", (raw) => agent.frames.push(JSON.parse(String(raw)) as Task));
  ws.on("close", (code) => (agent.closeCode = code));
  await new Promise<void>((res, rej) => {
    ws.once("open", () => res());
    ws.once("error", rej);
  });
  return agent;
}

const newToken = async (label = "s10e") => (await createAgentToken(pool, label)).token;

interface Row {
  id?: string;
  status?: string;
  body?: string;
  /** Âge de la ligne en secondes (ignoré si createdAt est fourni). */
  ageS?: number;
  createdAt?: string;
}

/** Insertion directe en base : ne déclenche rien côté serveur. */
async function insertMessage(row: Row = {}): Promise<string> {
  const id = row.id ?? randomUUID();
  await pool.query(
    `INSERT INTO messages (id, to_number, body, status, idempotency_key, api_key_id, created_at)
     VALUES ($1, '+33612345678', $2, $3, $4, $5,
             COALESCE($6::timestamptz, now() - make_interval(secs => $7)))`,
    [id, row.body ?? "bonjour", row.status ?? "PENDING", randomUUID(), apiKey.id, row.createdAt ?? null, row.ageS ?? 0],
  );
  return id;
}

async function statusOf(id: string): Promise<string> {
  const r = await pool.query<{ status: string }>("SELECT status FROM messages WHERE id = $1", [id]);
  return r.rows[0]!.status;
}

async function post(text = "bonjour"): Promise<string> {
  const res = await app!.inject({
    method: "POST",
    url: "/api/v1/messages",
    headers: { "x-api-key": apiKey.key, "idempotency-key": randomUUID() },
    payload: { to: "+33612345678", message: text },
  });
  expect(res.statusCode).toBe(202);
  return res.json<{ messageId: string }>().messageId;
}

/** Connecte l'agent et attend une première tâche : le déclenchement « connexion » est alors passé. */
async function connectWithSentinel(token: string): Promise<{ agent: Agent; sentinel: string }> {
  const sentinel = await insertMessage({ ageS: 10 });
  const agent = await connectAgent(token);
  await agent.receive(sentinel);
  return { agent, sentinel };
}

/** Nouvelle demande + heartbeat : à son arrivée, un cycle de transmission complet a eu lieu. */
async function flush(agent: Agent): Promise<string> {
  const id = await insertMessage();
  agent.heartbeat();
  await agent.receive(id);
  await sleep(QUIET_MS);
  return id;
}

describe("transmission d'une demande PENDING à l'agent", () => {
  it("transmet à la connexion une trame task complète, la demande étant déjà PROCESSING", async () => {
    await start();
    const id = await insertMessage({ body: "Votre code : 4242" });
    const agent = await connectAgent(await newToken());
    const frame = await agent.receive(id);
    expect(await statusOf(id)).toBe("PROCESSING");
    expect(frame).toEqual({
      v: 1,
      type: "task",
      taskId: id,
      messageId: id,
      to: "+33612345678",
      body: "Votre code : 4242",
    });
  });

  it("transmet une demande créée par POST sans attendre de heartbeat", async () => {
    await start();
    const { agent } = await connectWithSentinel(await newToken());
    const id = await post("via l'API");
    const frame = await agent.receive(id);
    expect(frame.body).toBe("via l'API");
    expect(frame.taskId).toBe(id);
    expect(await statusOf(id)).toBe("PROCESSING");
  });

  it("transmet au heartbeat suivant une demande insérée directement en base", async () => {
    await start();
    const { agent } = await connectWithSentinel(await newToken());
    const id = await insertMessage();
    agent.heartbeat();
    await agent.receive(id);
    expect(await statusOf(id)).toBe("PROCESSING");
  });

  it("transmet de la plus ancienne à la plus récente, l'identifiant départageant les ex aequo", async () => {
    await start();
    const base = Date.now() - 60_000;
    const at = (s: number) => new Date(base + s * 1000).toISOString();
    const uuid = (c: string) => `${c.repeat(8)}-0000-4000-8000-000000000000`;
    await insertMessage({ id: uuid("1"), createdAt: at(30) });
    await insertMessage({ id: uuid("c"), createdAt: at(20) });
    await insertMessage({ id: uuid("f"), createdAt: at(10) });
    await insertMessage({ id: uuid("a"), createdAt: at(20) });
    await insertMessage({ id: uuid("2"), createdAt: at(40) });
    const agent = await connectAgent(await newToken());
    await waitFor(() => agent.frames.length >= 5, "5 trames");
    expect(agent.ids()).toEqual([uuid("f"), uuid("a"), uuid("c"), uuid("1"), uuid("2")]);
  });
});

describe("agent absent", () => {
  it("garde la demande PENDING puis la transmet à la connexion suivante", async () => {
    await start();
    const id = await post();
    await sleep(QUIET_MS);
    expect(await statusOf(id)).toBe("PENDING");
    const agent = await connectAgent(await newToken());
    await agent.receive(id);
    expect(await statusOf(id)).toBe("PROCESSING");
  });

  it("garde PENDING une demande créée après la déconnexion de l'agent", async () => {
    await start();
    const token = await newToken();
    const { agent } = await connectWithSentinel(token);
    agent.ws.close();
    await agent.closed();
    await sleep(QUIET_MS);
    const id = await post();
    await sleep(QUIET_MS);
    expect(await statusOf(id)).toBe("PENDING");
    const next = await connectAgent(token);
    await next.receive(id);
    expect(await statusOf(id)).toBe("PROCESSING");
  });
});

describe("contenu du message (RG-10)", () => {
  it.each(["info", "debug"])(
    "n'envoie le contenu que sur le WebSocket, jamais dans les logs ni les réponses GET (niveau %s)",
    async (level) => {
      const a = await start({ LOG_LEVEL: level });
      const agent = await connectAgent(await newToken());
      const id = await post("SECRET-BODY-123456");
      expect((await agent.receive(id)).body).toBe("SECRET-BODY-123456");
      agent.heartbeat();
      const headers = { "x-api-key": apiKey.key };
      const one = await a.inject({ method: "GET", url: `/api/v1/messages/${id}`, headers });
      const list = await a.inject({ method: "GET", url: "/api/v1/messages", headers });
      await sleep(QUIET_MS);
      for (const res of [one, list]) {
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toContain("SECRET-BODY");
      }
      expect(logs.length).toBeGreaterThan(0);
      expect(logs).not.toContain("SECRET-BODY");
    },
  );

  it.each(["info", "debug"])("masque tout champ « body » passé au journal (niveau %s)", async (level) => {
    const a = await start({ LOG_LEVEL: level });
    a.log.info({ body: "SECRET-BODY-REDACT" }, "sonde body");
    expect(logs).toContain("sonde body");
    expect(logs).not.toContain("SECRET-BODY-REDACT");
  });
});

describe("pas de renvoi automatique (RG-09)", () => {
  it("ne renvoie pas une tâche PROCESSING après reconnexion", async () => {
    await start();
    const token = await newToken();
    const { agent } = await connectWithSentinel(token);
    agent.ws.close();
    await agent.closed();
    const pending = await insertMessage();
    const next = await connectAgent(token);
    await next.receive(pending);
    const last = await flush(next);
    expect(next.ids()).toEqual([pending, last]);
  });

  it("ne renvoie pas une tâche PROCESSING à la connexion qui remplace la précédente (4001)", async () => {
    await start();
    const token = await newToken();
    const { agent: first } = await connectWithSentinel(token);
    const second = await connectAgent(token);
    expect(await first.closed()).toBe(4001);
    const last = await flush(second);
    expect(second.ids()).toEqual([last]);
  });

  it("ne renvoie pas une tâche PROCESSING après redémarrage de l'application", async () => {
    await start();
    const token = await newToken();
    const { sentinel } = await connectWithSentinel(token);
    for (const s of sockets) s.terminate();
    await app!.close();
    await start();
    const agent = await connectAgent(token);
    const last = await flush(agent);
    expect(agent.ids()).toEqual([last]);
    expect(await statusOf(sentinel)).toBe("PROCESSING");
  });

  it("ne transmet jamais une demande PROCESSING, SENT, DELIVERED ou FAILED", async () => {
    await start();
    const others: Array<[string, string]> = [];
    for (const status of ["PROCESSING", "SENT", "DELIVERED", "FAILED"]) {
      others.push([await insertMessage({ status, ageS: 60 }), status]);
    }
    const { agent, sentinel } = await connectWithSentinel(await newToken());
    const last = await flush(agent);
    expect(agent.ids()).toEqual([sentinel, last]);
    for (const [id, status] of others) expect(await statusOf(id)).toBe(status);
  });

  it("n'émet qu'une trame par message sous une rafale de heartbeats et de POST concurrents", async () => {
    await start();
    const { agent, sentinel } = await connectWithSentinel(await newToken());
    const ids = [sentinel];
    for (let i = 0; i < 20; i += 1) ids.push(await insertMessage());
    const posts: Array<Promise<string>> = [];
    for (let i = 0; i < 10; i += 1) {
      for (let j = 0; j < 10; j += 1) agent.heartbeat();
      posts.push(post(`rafale ${i}`));
    }
    ids.push(...(await Promise.all(posts)));
    await waitFor(() => ids.every((id) => agent.ids().includes(id)), "toutes les tâches");
    await sleep(QUIET_MS);
    const final = await post("dernière");
    ids.push(final);
    await agent.receive(final);
    await sleep(QUIET_MS);
    expect([...agent.ids()].sort()).toEqual([...ids].sort());
  });
});

describe("token révoqué en cours de connexion", () => {
  async function revoke(): Promise<void> {
    await pool.query("UPDATE agent_tokens SET revoked_at = now()");
  }

  it("au heartbeat : ferme avec 4003 sans transmettre, la demande reste PENDING", async () => {
    await start();
    const { agent, sentinel } = await connectWithSentinel(await newToken());
    await revoke();
    const id = await insertMessage();
    agent.heartbeat();
    expect(await agent.closed()).toBe(4003);
    await sleep(QUIET_MS);
    expect(agent.ids()).toEqual([sentinel]);
    expect(await statusOf(id)).toBe("PENDING");
  });

  it("au POST : ne transmet rien et ferme avec 4003 au plus tard au heartbeat, la demande reste PENDING", async () => {
    await start();
    const { agent, sentinel } = await connectWithSentinel(await newToken());
    await revoke();
    const id = await post();
    await sleep(QUIET_MS);
    expect(agent.ids()).toEqual([sentinel]);
    expect(await statusOf(id)).toBe("PENDING");
    // L'implémentation peut avoir déjà fermé la connexion lors du POST.
    if (agent.ws.readyState === WebSocket.OPEN) agent.heartbeat();
    expect(await agent.closed()).toBe(4003);
    expect(agent.ids()).toEqual([sentinel]);
    expect(await statusOf(id)).toBe("PENDING");
  });
});

describe("demandes plus vieilles que la rétention", () => {
  const cases: Array<[string, Record<string, string>, number, number]> = [
    ["par défaut (24 h)", {}, 25 * HOUR_S, 23 * HOUR_S],
    ["configurée à 1 h", { BODY_RETENTION_MS: "3600000" }, 2 * HOUR_S, HOUR_S / 2],
  ];

  it.each(cases)("ne les transmet jamais, rétention %s", async (_name, env, oldAge, recentAge) => {
    await start(env);
    // Insérées après le démarrage : la purge initiale ne peut pas les avoir retirées.
    await sleep(QUIET_MS);
    const old = await insertMessage({ ageS: oldAge });
    const recent = await insertMessage({ ageS: recentAge });
    const agent = await connectAgent(await newToken());
    await agent.receive(recent);
    const last = await flush(agent);
    expect(agent.ids()).toEqual([recent, last]);
    expect(await statusOf(old)).not.toBe("PROCESSING");
  });
});
