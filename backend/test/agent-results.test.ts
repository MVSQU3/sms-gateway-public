import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createAgentToken } from "../src/agent.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

// Machine parfois lente : délais larges. Ils ne rallongent que les échecs.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const WAIT_MS = 5000;
/** Délai borné laissé à un effet indésirable pour se produire. */
const QUIET_MS = 200;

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

interface Frame {
  v: number;
  type: string;
  taskId: string;
  messageId?: string;
  status?: string;
  body?: string;
}

interface Agent {
  ws: WebSocket;
  frames: Frame[];
  closeCode: number | undefined;
  taskIds(): string[];
  acks(): Frame[];
  heartbeat(): void;
  result(taskId: unknown, status: unknown, extra?: Record<string, unknown>): void;
  receive(taskId: string): Promise<Frame>;
  /** Attend que le nombre total d'ack reçus atteigne `count`. */
  ackCount(count: number): Promise<Frame[]>;
  closed(): Promise<number>;
}

async function connectAgent(token: string): Promise<Agent> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/agent/ws`, {
    headers: { authorization: `Bearer ${token}` },
  });
  sockets.push(ws);
  const agent: Agent = {
    ws,
    frames: [],
    closeCode: undefined,
    taskIds: () => agent.frames.filter((f) => f.type === "task").map((f) => f.taskId),
    acks: () => agent.frames.filter((f) => f.type === "ack"),
    heartbeat: () => ws.send(JSON.stringify({ v: 1, type: "heartbeat" })),
    result: (taskId, status, extra = {}) =>
      ws.send(JSON.stringify({ v: 1, type: "result", taskId, status, ...extra })),
    async receive(taskId) {
      await waitFor(() => agent.taskIds().includes(taskId), `trame task de ${taskId}`);
      return agent.frames.find((f) => f.type === "task" && f.taskId === taskId)!;
    },
    async ackCount(count) {
      await waitFor(() => agent.acks().length >= count, `${count} ack (reçus : ${agent.acks().length})`);
      return agent.acks();
    },
    async closed() {
      await waitFor(() => agent.closeCode !== undefined, "fermeture");
      return agent.closeCode!;
    },
  };
  ws.on("message", (raw) => agent.frames.push(JSON.parse(String(raw)) as Frame));
  ws.on("close", (code) => (agent.closeCode = code));
  await new Promise<void>((res, rej) => {
    ws.once("open", () => res());
    ws.once("error", rej);
  });
  return agent;
}

const newToken = async () => (await createAgentToken(pool, "s10e")).token;

const ack = (taskId: string, status: string) => ({ v: 1, type: "ack", taskId, status });

interface Seed {
  status?: string;
  body?: string | null;
  failureReason?: string;
  sent?: boolean;
  delivered?: boolean;
}

/** Insertion directe, datée d'une heure plus tôt pour que toute écriture se voie dans updated_at. */
async function seed(s: Seed = {}): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO messages (id, to_number, body, status, failure_reason, idempotency_key, api_key_id,
                           created_at, updated_at, sent_at, delivered_at)
     VALUES ($1, '+33612345678', $2, $3, $4, $5, $6,
             now() - interval '1 hour', now() - interval '1 hour',
             CASE WHEN $7::boolean THEN now() - interval '50 minutes' END,
             CASE WHEN $8::boolean THEN now() - interval '40 minutes' END)`,
    [
      id,
      s.body === undefined ? "bonjour" : s.body,
      s.status ?? "PROCESSING",
      s.failureReason ?? null,
      randomUUID(),
      apiKey.id,
      s.sent ?? false,
      s.delivered ?? false,
    ],
  );
  return id;
}

interface Row {
  status: string;
  body: string | null;
  failure_reason: string | null;
  updated_at: Date;
  sent_at: Date | null;
  delivered_at: Date | null;
}

async function rowOf(id: string): Promise<Row> {
  const r = await pool.query<Row>(
    "SELECT status, body, failure_reason, updated_at, sent_at, delivered_at FROM messages WHERE id = $1",
    [id],
  );
  return r.rows[0]!;
}

async function get(id: string) {
  const res = await app!.inject({
    method: "GET",
    url: `/api/v1/messages/${id}`,
    headers: { "x-api-key": apiKey.key },
  });
  expect(res.statusCode).toBe(200);
  return res;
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

/** Démarre l'application et connecte un agent. */
async function setup(): Promise<{ token: string; agent: Agent }> {
  await start();
  const token = await newToken();
  return { token, agent: await connectAgent(token) };
}

/**
 * Preuve de traitement : les résultats étant traités dans l'ordre, l'ack d'un résultat témoin
 * signifie que tout ce qui le précède sur la connexion a été traité.
 */
async function witness(agent: Agent): Promise<string> {
  const id = await seed();
  agent.result(id, "SENT");
  await waitFor(() => agent.acks().some((a) => a.taskId === id), "ack du résultat témoin");
  return id;
}

/** Nouvelle demande + heartbeat : à son arrivée, un cycle de transmission complet a eu lieu. */
async function flush(agent: Agent): Promise<string> {
  const id = await seed({ status: "PENDING" });
  // La ligne est datée d'une heure plus tôt, bien en deçà de la rétention par défaut.
  agent.heartbeat();
  await agent.receive(id);
  await sleep(QUIET_MS);
  return id;
}

describe("résultat appliqué", () => {
  it("SENT : enregistre la date d'envoi, efface le texte, accuse réception et se voit par GET", async () => {
    const { agent } = await setup();
    const id = await post("texte à effacer");
    await agent.receive(id);
    const before = await rowOf(id);
    await sleep(20);
    agent.result(id, "SENT");
    expect(await agent.ackCount(1)).toEqual([ack(id, "SENT")]);
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "SENT", body: null, failure_reason: null, delivered_at: null });
    expect(row.sent_at).toBeInstanceOf(Date);
    expect(row.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    expect((await get(id)).json()).toMatchObject({
      messageId: id,
      status: "SENT",
      failureReason: null,
      sentAt: row.sent_at!.toISOString(),
      deliveredAt: null,
    });
  });

  it("FAILED : enregistre le motif, efface le texte et le montre par GET", async () => {
    const { agent } = await setup();
    const id = await seed();
    const before = await rowOf(id);
    agent.result(id, "FAILED", { reason: "NO_SERVICE" });
    expect(await agent.ackCount(1)).toEqual([ack(id, "FAILED")]);
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: "FAILED",
      failure_reason: "NO_SERVICE",
      body: null,
      sent_at: null,
      delivered_at: null,
    });
    expect(row.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    expect((await get(id)).json()).toMatchObject({
      status: "FAILED",
      failureReason: "NO_SERVICE",
      sentAt: null,
      deliveredAt: null,
    });
  });

  it("accepte chacun des douze motifs d'échec et l'enregistre tel quel", async () => {
    const { agent } = await setup();
    const reasons = [
      "INVALID_NUMBER",
      "EMPTY_MESSAGE",
      "PERMISSION_DENIED",
      "SIM_ABSENT",
      "GENERIC_FAILURE",
      "RADIO_OFF",
      "NULL_PDU",
      "NO_SERVICE",
      "UNKNOWN",
      "PREFIX_NOT_ALLOWED",
      "AGENT_DAILY_QUOTA",
      "AGENT_RATE_LIMIT",
    ];
    const ids: string[] = [];
    for (const reason of reasons) {
      const id = await seed();
      ids.push(id);
      agent.result(id, "FAILED", { reason });
    }
    expect(await agent.ackCount(reasons.length)).toEqual(ids.map((id) => ack(id, "FAILED")));
    for (const [i, id] of ids.entries()) {
      expect(await rowOf(id)).toMatchObject({ status: "FAILED", failure_reason: reasons[i] });
    }
  });

  it("DELIVERED après SENT : enregistre la date de remise et conserve la date d'envoi", async () => {
    const { agent } = await setup();
    const id = await seed({ status: "SENT", sent: true });
    const before = await rowOf(id);
    agent.result(id, "DELIVERED");
    expect(await agent.ackCount(1)).toEqual([ack(id, "DELIVERED")]);
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "DELIVERED", body: null, failure_reason: null });
    expect(row.sent_at).toEqual(before.sent_at);
    expect(row.delivered_at).toBeInstanceOf(Date);
    expect(row.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    expect((await get(id)).json()).toMatchObject({
      status: "DELIVERED",
      sentAt: before.sent_at!.toISOString(),
      deliveredAt: row.delivered_at!.toISOString(),
    });
  });

  it("FAILED après SENT : enregistre le motif et conserve la date d'envoi", async () => {
    const { agent } = await setup();
    const id = await seed({ status: "SENT", sent: true });
    const before = await rowOf(id);
    agent.result(id, "FAILED", { reason: "GENERIC_FAILURE" });
    expect(await agent.ackCount(1)).toEqual([ack(id, "FAILED")]);
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "FAILED", failure_reason: "GENERIC_FAILURE", body: null });
    expect(row.sent_at).toEqual(before.sent_at);
    expect(row.delivered_at).toBeNull();
    expect((await get(id)).json()).toMatchObject({
      status: "FAILED",
      failureReason: "GENERIC_FAILURE",
      sentAt: before.sent_at!.toISOString(),
    });
  });

  it("n'enregistre pas de motif joint à un résultat SENT ou DELIVERED", async () => {
    const { agent } = await setup();
    const id = await seed();
    agent.result(id, "SENT", { reason: "RADIO_OFF" });
    await agent.ackCount(1);
    expect(await rowOf(id)).toMatchObject({ status: "SENT", failure_reason: null });
    agent.result(id, "DELIVERED", { reason: "RADIO_OFF" });
    await agent.ackCount(2);
    expect(await rowOf(id)).toMatchObject({ status: "DELIVERED", failure_reason: null });
  });

  it("sans DELIVERED, la demande reste SENT, même après heartbeat et reconnexion", async () => {
    const { token, agent } = await setup();
    const id = await seed();
    agent.result(id, "SENT");
    await agent.ackCount(1);
    await flush(agent);
    const next = await connectAgent(token);
    await flush(next);
    expect(await rowOf(id)).toMatchObject({ status: "SENT", delivered_at: null });
    expect((await get(id)).json()).toMatchObject({ status: "SENT", deliveredAt: null });
  });

  it("applique un résultat réémis par l'agent sur une nouvelle connexion", async () => {
    const { token, agent } = await setup();
    const id = await post();
    await agent.receive(id);
    agent.ws.close();
    await agent.closed();
    const next = await connectAgent(token);
    next.result(id, "SENT");
    expect(await next.ackCount(1)).toEqual([ack(id, "SENT")]);
    expect(await rowOf(id)).toMatchObject({ status: "SENT" });
  });

  it("traite dans l'ordre d'arrivée des SENT et DELIVERED envoyés coup sur coup", async () => {
    const { agent } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) ids.push(await seed());
    for (const id of ids) {
      agent.result(id, "SENT");
      agent.result(id, "DELIVERED");
    }
    expect(await agent.ackCount(20)).toEqual(ids.flatMap((id) => [ack(id, "SENT"), ack(id, "DELIVERED")]));
    for (const id of ids) {
      const row = await rowOf(id);
      expect(row.status).toBe("DELIVERED");
      expect(row.sent_at).toBeInstanceOf(Date);
      expect(row.delivered_at).toBeInstanceOf(Date);
    }
  });
});

describe("résultat déjà enregistré", () => {
  const cases: Array<[string, Seed, string, string | undefined]> = [
    ["SENT répété", { status: "SENT", sent: true }, "SENT", undefined],
    ["DELIVERED répété", { status: "DELIVERED", sent: true, delivered: true }, "DELIVERED", undefined],
    ["SENT réémis après DELIVERED", { status: "DELIVERED", sent: true, delivered: true }, "SENT", undefined],
    ["SENT réémis après SENT puis FAILED", { status: "FAILED", sent: true, failureReason: "RADIO_OFF" }, "SENT", undefined],
    ["FAILED répété avec le même motif", { status: "FAILED", failureReason: "RADIO_OFF" }, "FAILED", "RADIO_OFF"],
  ];

  it.each(cases)("%s : accuse réception sans modifier la demande", async (_name, state, status, reason) => {
    const { agent } = await setup();
    const id = await seed({ ...state, body: null });
    const before = await rowOf(id);
    agent.result(id, status, reason ? { reason } : {});
    expect(await agent.ackCount(1)).toEqual([ack(id, status)]);
    expect(await rowOf(id)).toEqual(before);
  });

  it("le même résultat envoyé deux fois donne deux ack et une seule écriture", async () => {
    const { agent } = await setup();
    const id = await seed();
    agent.result(id, "SENT");
    await agent.ackCount(1);
    const first = await rowOf(id);
    await sleep(20);
    agent.result(id, "SENT");
    expect(await agent.ackCount(2)).toEqual([ack(id, "SENT"), ack(id, "SENT")]);
    expect(await rowOf(id)).toEqual(first);
  });
});

describe("résultat rejeté", () => {
  const cases: Array<[string, Seed, string, string | undefined]> = [
    ["DELIVERED avant SENT", { status: "PROCESSING" }, "DELIVERED", undefined],
    ["SENT sur une demande PENDING", { status: "PENDING" }, "SENT", undefined],
    ["DELIVERED sur une demande PENDING", { status: "PENDING" }, "DELIVERED", undefined],
    ["FAILED sur une demande PENDING", { status: "PENDING" }, "FAILED", "RADIO_OFF"],
    ["FAILED après DELIVERED", { status: "DELIVERED", sent: true, delivered: true }, "FAILED", "RADIO_OFF"],
    ["SENT après un échec sans envoi", { status: "FAILED", failureReason: "RADIO_OFF" }, "SENT", undefined],
    ["DELIVERED après FAILED", { status: "FAILED", sent: true, failureReason: "RADIO_OFF" }, "DELIVERED", undefined],
    ["FAILED avec un autre motif", { status: "FAILED", failureReason: "RADIO_OFF" }, "FAILED", "NO_SERVICE"],
    ["FAILED sur une demande expirée", { status: "FAILED", failureReason: "EXPIRED" }, "FAILED", "UNKNOWN"],
  ];

  it.each(cases)("%s : ni ack ni écriture, connexion maintenue", async (_name, state, status, reason) => {
    const { agent } = await setup();
    // Laisse passer la transmission déclenchée par la connexion : une ligne PENDING doit le rester.
    await sleep(QUIET_MS);
    const id = await seed(state);
    const before = await rowOf(id);
    agent.result(id, status, reason ? { reason } : {});
    const other = await witness(agent);
    expect(agent.acks()).toEqual([ack(other, "SENT")]);
    expect(await rowOf(id)).toEqual(before);
    expect(agent.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("message inconnu : ni ack ni création de demande, connexion maintenue", async () => {
    const { agent } = await setup();
    agent.result(randomUUID(), "SENT");
    const other = await witness(agent);
    expect(agent.acks()).toEqual([ack(other, "SENT")]);
    const count = await pool.query<{ n: string }>("SELECT count(*) AS n FROM messages");
    expect(count.rows[0]!.n).toBe("1");
    expect(agent.ws.readyState).toBe(WebSocket.OPEN);
  });

  it.each(["info", "debug"])("est journalisé sans le contenu du message (niveau %s)", async (level) => {
    await start({ LOG_LEVEL: level });
    const agent = await connectAgent(await newToken());
    const id = await seed({ body: "SECRET-BODY-REJECT" });
    await sleep(QUIET_MS);
    const mark = logs.length;
    agent.result(id, "DELIVERED", { body: "SECRET-BODY-ECHO" });
    await waitFor(() => logs.length > mark, "journalisation du rejet");
    await sleep(QUIET_MS);
    expect(logs).not.toContain("SECRET-BODY");
    expect(agent.acks()).toEqual([]);
  });

  it("ne compte pas comme trame invalide : plusieurs rejets d'affilée ne ferment pas la connexion", async () => {
    const { agent } = await setup();
    const id = await seed();
    for (let i = 0; i < 5; i += 1) agent.result(id, "DELIVERED");
    for (let i = 0; i < 5; i += 1) agent.result(randomUUID(), "SENT");
    const other = await witness(agent);
    expect(agent.acks()).toEqual([ack(other, "SENT")]);
    expect(agent.closeCode).toBeUndefined();
  });
});

describe("résultat mal formé", () => {
  const cases: Array<[string, (id: string) => Record<string, unknown>]> = [
    ["identifiant non UUID", () => ({ taskId: "SECRET-TASK", status: "SENT" })],
    ["identifiant absent", () => ({ status: "SENT" })],
    ["statut inconnu", (taskId) => ({ taskId, status: "LOST" })],
    ["statut PROCESSING", (taskId) => ({ taskId, status: "PROCESSING" })],
    ["échec sans motif", (taskId) => ({ taskId, status: "FAILED" })],
    ["motif EXPIRED", (taskId) => ({ taskId, status: "FAILED", reason: "EXPIRED" })],
    ["motif en texte libre", (taskId) => ({ taskId, status: "FAILED", reason: "SECRET-REASON : code 4242" })],
  ];

  it.each(cases)("%s : ignoré, et trois d'affilée ferment en 1008", async (_name, fields) => {
    const { agent } = await setup();
    const id = await seed();
    const before = await rowOf(id);
    for (let i = 0; i < 3; i += 1) agent.ws.send(JSON.stringify({ v: 1, type: "result", ...fields(id) }));
    expect(await agent.closed()).toBe(1008);
    await sleep(QUIET_MS);
    expect(agent.acks()).toEqual([]);
    expect(await rowOf(id)).toEqual(before);
    expect(logs).not.toContain("SECRET-REASON");
    expect(logs).not.toContain("SECRET-TASK");
  });

  it("s'ajoute aux autres trames invalides pour la fermeture en 1008", async () => {
    const { agent } = await setup();
    const id = await seed();
    agent.result(id, "LOST");
    agent.ws.send("pas du JSON");
    agent.result(id, "FAILED");
    expect(await agent.closed()).toBe(1008);
  });

  it("un résultat valide remet à zéro le compte des trames invalides", async () => {
    const { agent } = await setup();
    const id = await seed();
    const before = await rowOf(id);
    agent.result(id, "LOST");
    agent.result(id, "FAILED");
    const first = await witness(agent);
    agent.result(id, "LOST");
    agent.result(id, "FAILED");
    const second = await witness(agent);
    expect(agent.acks()).toEqual([ack(first, "SENT"), ack(second, "SENT")]);
    expect(agent.closeCode).toBeUndefined();
    expect(await rowOf(id)).toEqual(before);
  });
});

describe("token révoqué ou connexion remplacée", () => {
  it("token révoqué au moment du résultat : rien n'est écrit, pas d'ack, fermeture 4003", async () => {
    const { agent } = await setup();
    const id = await seed();
    const before = await rowOf(id);
    await pool.query("UPDATE agent_tokens SET revoked_at = now()");
    agent.result(id, "SENT");
    expect(await agent.closed()).toBe(4003);
    await sleep(QUIET_MS);
    expect(agent.acks()).toEqual([]);
    expect(await rowOf(id)).toEqual(before);
  });

  it("ignore le résultat arrivant d'une connexion déjà remplacée (4001)", async () => {
    const { token, agent: first } = await setup();
    const id = await seed();
    const before = await rowOf(id);
    // L'ancien client cesse de lire : il ignore la fermeture 4001 et peut encore émettre.
    first.ws.pause();
    // À l'ouverture de la seconde connexion, le serveur a déjà remplacé la première.
    const second = await connectAgent(token);
    expect(first.ws.readyState).toBe(WebSocket.OPEN);
    first.result(id, "SENT");
    first.ws.resume();
    expect(await first.closed()).toBe(4001);
    const other = await witness(second);
    await sleep(QUIET_MS);
    expect(first.acks()).toEqual([]);
    expect(second.acks()).toEqual([ack(other, "SENT")]);
    expect(await rowOf(id)).toEqual(before);
  });
});

describe("file d'attente des résultats", () => {
  it("garde au plus 100 résultats en attente par connexion et ignore l'excédent sans fermer", async () => {
    const { agent } = await setup();
    const id = await seed();
    const locker = await pool.connect();
    try {
      await locker.query("BEGIN");
      await locker.query("SELECT 1 FROM messages WHERE id = $1 FOR UPDATE", [id]);
      for (let i = 0; i < 150; i += 1) agent.result(id, "SENT");
      // Le pong suit le traitement des trames précédentes : les 150 résultats ont été reçus.
      const pong = new Promise<void>((res) => agent.ws.once("pong", () => res()));
      agent.ws.ping();
      await pong;
      await sleep(QUIET_MS);
      expect(agent.acks()).toEqual([]);
      await locker.query("COMMIT");
    } finally {
      await locker.query("ROLLBACK");
      locker.release();
    }
    await agent.ackCount(100);
    await sleep(QUIET_MS * 3);
    expect(agent.acks()).toHaveLength(100);
    const other = await witness(agent);
    expect(agent.acks()).toHaveLength(101);
    expect(agent.acks().at(-1)).toEqual(ack(other, "SENT"));
    expect(agent.closeCode).toBeUndefined();
    expect(await rowOf(id)).toMatchObject({ status: "SENT" });
  });
});

describe("aucun renvoi automatique (RG-09)", () => {
  const cases: Array<[string, Array<[string, Record<string, unknown>]>]> = [
    ["FAILED", [["FAILED", { reason: "GENERIC_FAILURE" }]]],
    ["SENT", [["SENT", {}]]],
    ["DELIVERED", [["SENT", {}], ["DELIVERED", {}]]],
  ];

  it.each(cases)(
    "après un résultat %s, ni heartbeat ni reconnexion ne retransmettent la tâche",
    async (final, results) => {
      const { token, agent } = await setup();
      const id = await post();
      await agent.receive(id);
      for (const [status, extra] of results) agent.result(id, status, extra);
      await agent.ackCount(results.length);
      const afterHeartbeat = await flush(agent);
      expect(agent.taskIds()).toEqual([id, afterHeartbeat]);
      agent.ws.close();
      await agent.closed();
      const next = await connectAgent(token);
      const afterReconnect = await flush(next);
      expect(next.taskIds()).toEqual([afterReconnect]);
      // Réémission d'un résultat après reconnexion : accusée, toujours sans retransmission.
      const [status, extra] = results.at(-1)!;
      next.result(id, status, extra);
      expect(await next.ackCount(1)).toEqual([ack(id, status)]);
      const last = await flush(next);
      expect(next.taskIds()).toEqual([afterReconnect, last]);
      expect(await rowOf(id)).toMatchObject({ status: final });
    },
  );
});

describe("contenu du message (RG-10)", () => {
  it.each(["info", "debug"])(
    "n'apparaît ni dans les logs, ni dans les ack, ni dans les GET (niveau %s)",
    async (level) => {
      const a = await start({ LOG_LEVEL: level });
      const agent = await connectAgent(await newToken());
      const id = await post("SECRET-BODY-123456");
      await agent.receive(id);
      const extra = { body: "SECRET-BODY-ECHO" };
      agent.result(id, "SENT", extra);
      agent.result(id, "DELIVERED", extra);
      agent.result(id, "FAILED", { ...extra, reason: "RADIO_OFF" }); // rejeté
      agent.result(id, "FAILED", { ...extra, reason: "SECRET-BODY-REASON" }); // mal formé
      agent.result(id, "SENT", extra); // déjà enregistré
      expect(await agent.ackCount(3)).toEqual([ack(id, "SENT"), ack(id, "DELIVERED"), ack(id, "SENT")]);
      const list = await a.inject({
        method: "GET",
        url: "/api/v1/messages",
        headers: { "x-api-key": apiKey.key },
      });
      const one = await get(id);
      await sleep(QUIET_MS);
      expect(list.statusCode).toBe(200);
      for (const res of [one, list]) expect(res.body).not.toContain("SECRET-BODY");
      expect(logs.length).toBeGreaterThan(0);
      expect(logs).not.toContain("SECRET-BODY");
      expect((await rowOf(id)).body).toBeNull();
    },
  );
});

describe("résultat UNKNOWN de l'agent (reprise après mort du process, ADR 0012)", () => {
  it("sur une demande PROCESSING : passe UNKNOWN, efface le texte, accuse réception et se voit par GET", async () => {
    const { agent } = await setup();
    const id = await post("texte à effacer");
    await agent.receive(id);
    const before = await rowOf(id);
    await sleep(20);
    agent.result(id, "UNKNOWN");
    expect(await agent.ackCount(1)).toEqual([ack(id, "UNKNOWN")]);
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: "UNKNOWN",
      body: null,
      failure_reason: null,
      sent_at: null,
      delivered_at: null,
    });
    expect(row.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime());
    expect((await get(id)).json()).toMatchObject({
      status: "UNKNOWN",
      failureReason: null,
      sentAt: null,
      deliveredAt: null,
    });
  });

  it("n'enregistre pas de motif joint à un résultat UNKNOWN", async () => {
    const { agent } = await setup();
    const id = await seed();
    agent.result(id, "UNKNOWN", { reason: "RADIO_OFF" });
    expect(await agent.ackCount(1)).toEqual([ack(id, "UNKNOWN")]);
    expect(await rowOf(id)).toMatchObject({ status: "UNKNOWN", failure_reason: null });
  });

  it.each<[string, Seed]>([
    ["SENT", { status: "SENT", sent: true }],
    ["DELIVERED", { status: "DELIVERED", sent: true, delivered: true }],
    ["FAILED", { status: "FAILED", failureReason: "RADIO_OFF" }],
    ["UNKNOWN", { status: "UNKNOWN" }],
  ])("sur une demande déjà %s : accuse réception sans rien modifier", async (_name, state) => {
    const { agent } = await setup();
    const id = await seed({ ...state, body: null });
    const before = await rowOf(id);
    agent.result(id, "UNKNOWN");
    expect(await agent.ackCount(1)).toEqual([ack(id, "UNKNOWN")]);
    expect(await rowOf(id)).toEqual(before);
  });

  it("sur une demande PENDING : ni ack ni écriture, connexion maintenue", async () => {
    const { agent } = await setup();
    await sleep(QUIET_MS);
    const id = await seed({ status: "PENDING" });
    const before = await rowOf(id);
    for (let i = 0; i < 5; i += 1) agent.result(id, "UNKNOWN");
    const other = await witness(agent);
    expect(agent.acks()).toEqual([ack(other, "SENT")]);
    expect(await rowOf(id)).toEqual(before);
    expect(agent.closeCode).toBeUndefined();
  });

  it("ne compte pas comme trame invalide : plusieurs UNKNOWN d'affilée ne ferment pas la connexion", async () => {
    const { agent } = await setup();
    const id = await seed();
    for (let i = 0; i < 5; i += 1) agent.result(id, "UNKNOWN");
    expect(await agent.ackCount(5)).toEqual(Array.from({ length: 5 }, () => ack(id, "UNKNOWN")));
    expect(agent.closeCode).toBeUndefined();
  });

  it.each<[string, string | null]>([
    ["SENT", null],
    ["DELIVERED", null],
    ["FAILED", "NO_SERVICE"],
  ])("accepte ensuite un résultat %s tardif", async (status, reason) => {
    const { agent } = await setup();
    const id = await seed();
    agent.result(id, "UNKNOWN");
    agent.result(id, status, reason ? { reason } : {});
    expect(await agent.ackCount(2)).toEqual([ack(id, "UNKNOWN"), ack(id, status)]);
    expect(await rowOf(id)).toMatchObject({ status, failure_reason: reason });
  });

  it("ne provoque aucune retransmission de la tâche, ni au heartbeat ni à la reconnexion", async () => {
    const { token, agent } = await setup();
    const id = await post();
    await agent.receive(id);
    agent.result(id, "UNKNOWN");
    await agent.ackCount(1);
    const afterHeartbeat = await flush(agent);
    expect(agent.taskIds()).toEqual([id, afterHeartbeat]);
    agent.ws.close();
    await agent.closed();
    const next = await connectAgent(token);
    const afterReconnect = await flush(next);
    expect(next.taskIds()).toEqual([afterReconnect]);
    expect(await rowOf(id)).toMatchObject({ status: "UNKNOWN" });
  });
});
