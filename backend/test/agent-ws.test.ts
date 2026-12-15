import { Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createAgentToken, generateAgentToken, hashAgentToken } from "../src/agent.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const HEARTBEAT_MS = 100;
const WAIT_MS = 3000;

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let logs = "";
let port = 0;
const sockets: WebSocket[] = [];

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
  for (const s of sockets) s.terminate();
  sockets.length = 0;
  await app?.close();
  app = undefined;
});

async function start(level = "debug"): Promise<FastifyInstance> {
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  const config = loadConfig({ AGENT_HEARTBEAT_MS: String(HEARTBEAT_MS), LOG_LEVEL: level });
  app = (buildApp as (...a: unknown[]) => FastifyInstance)(config, stream, pool);
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as { port: number }).port;
  return app;
}

function withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timeout : ${what}`)), WAIT_MS)),
  ]);
}

function connect(path: string, headers: Record<string, string> = {}): WebSocket {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
  sockets.push(ws);
  return ws;
}

/** Attend l'ouverture ; rejette si l'upgrade est refusé. */
function opened(ws: WebSocket): Promise<void> {
  return withTimeout(
    new Promise<void>((res, rej) => {
      ws.once("open", () => res());
      ws.once("unexpected-response", (_req, r) => rej(new Error(`upgrade refusé : ${r.statusCode}`)));
      ws.once("error", rej);
    }),
    "open",
  );
}

/** Renvoie le statut HTTP et le corps d'un upgrade refusé ; échoue si la connexion s'ouvre. */
function rejected(ws: WebSocket): Promise<{ status: number; body: string }> {
  return withTimeout(
    new Promise((res, rej) => {
      ws.once("open", () => rej(new Error("la connexion ne devait pas s'ouvrir")));
      ws.once("unexpected-response", (_req, r) => {
        let body = "";
        r.on("data", (c: Buffer) => (body += c.toString()));
        r.on("end", () => res({ status: r.statusCode ?? 0, body }));
      });
      ws.once("error", () => undefined);
    }),
    "upgrade refusé",
  );
}

function closed(ws: WebSocket): Promise<number> {
  return withTimeout(new Promise<number>((res) => ws.once("close", (code) => res(code))), "close");
}

async function agentToken(label = "s10e"): Promise<{ id: string; token: string }> {
  return createAgentToken(pool, label);
}

async function lastHeartbeat(id: string): Promise<Date | null> {
  const r = await pool.query<{ last_heartbeat_at: Date | null }>(
    "SELECT last_heartbeat_at FROM agent_tokens WHERE id = $1",
    [id],
  );
  return r.rows[0]!.last_heartbeat_at;
}

async function waitFor<T>(fn: () => Promise<T | null | undefined>, what: string): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timeout : ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

describe("GET /agent/ws : refus de l'upgrade (401 identique)", () => {
  async function expect401(ws: WebSocket): Promise<{ status: number; body: string }> {
    const r = await rejected(ws);
    expect(r.status).toBe(401);
    return r;
  }

  it("refuse sans token", async () => {
    await start();
    await expect401(connect("/agent/ws"));
  });

  it("refuse un token inconnu", async () => {
    await start();
    await expect401(connect("/agent/ws", bearer(generateAgentToken())));
  });

  it("refuse un token révoqué", async () => {
    await start();
    const { id, token } = await agentToken();
    await pool.query("UPDATE agent_tokens SET revoked_at = now() WHERE id = $1", [id]);
    await expect401(connect("/agent/ws", bearer(token)));
  });

  it("refuse une clé API à la place du token agent", async () => {
    await start();
    const { key } = await createTestKey(pool);
    await expect401(connect("/agent/ws", bearer(key)));
  });

  it("refuse un token passé dans l'URL, même valide", async () => {
    await start();
    const { token } = await agentToken();
    await expect401(connect(`/agent/ws?token=${token}`));
  });

  it("donne la même réponse pour absent, inconnu, révoqué, clé API et URL", async () => {
    await start();
    const revoked = await agentToken("revoque");
    await pool.query("UPDATE agent_tokens SET revoked_at = now() WHERE id = $1", [revoked.id]);
    const { key } = await createTestKey(pool);
    const valid = await agentToken("valide");
    const attempts = [
      connect("/agent/ws"),
      connect("/agent/ws", bearer(generateAgentToken())),
      connect("/agent/ws", bearer(revoked.token)),
      connect("/agent/ws", bearer(key)),
      connect(`/agent/ws?token=${valid.token}`),
    ];
    const results = await Promise.all(attempts.map(rejected));
    for (const r of results) {
      expect(r.status).toBe(401);
      expect(r.body).toBe(results[0]!.body);
    }
  });

  it("n'ouvre aucune connexion et ne met pas à jour le heartbeat après un refus", async () => {
    await start();
    const { id } = await agentToken();
    await expect401Closed(connect("/agent/ws", bearer("smsgw_agent_inconnu")));
    expect(await lastHeartbeat(id)).toBeNull();
  });

  async function expect401Closed(ws: WebSocket): Promise<void> {
    const r = await rejected(ws);
    expect(r.status).toBe(401);
    expect(ws.readyState).not.toBe(WebSocket.OPEN);
  }
});

describe("séparation agent / API", () => {
  it("un token agent n'ouvre pas /api/v1/messages (401)", async () => {
    const a = await start();
    const { token } = await agentToken();
    const res = await a.inject({ method: "GET", url: "/api/v1/messages", headers: bearer(token) });
    expect(res.statusCode).toBe(401);
  });

  it("une clé API n'ouvre pas /agent/ws", async () => {
    await start();
    const { key } = await createTestKey(pool);
    const r = await rejected(connect("/agent/ws", bearer(key)));
    expect(r.status).toBe(401);
  });
});

describe("connexion et heartbeat", () => {
  it("accepte un token agent valide", async () => {
    await start();
    const { token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("enregistre last_heartbeat_at à la réception d'une trame heartbeat", async () => {
    await start();
    const { id, token } = await agentToken();
    expect(await lastHeartbeat(id)).toBeNull();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    ws.send(JSON.stringify({ v: 1, type: "heartbeat" }));
    const at = await waitFor(() => lastHeartbeat(id), "last_heartbeat_at");
    expect(Date.now() - at.getTime()).toBeLessThan(10_000);
  });
});

describe("connexion unique", () => {
  it("ferme la première connexion avec 4001 et garde la seconde ouverte", async () => {
    await start();
    const { token } = await agentToken();
    const first = connect("/agent/ws", bearer(token));
    await opened(first);
    const firstClosed = closed(first);
    const second = connect("/agent/ws", bearer(token));
    await opened(second);
    expect(await firstClosed).toBe(4001);
    expect(second.readyState).toBe(WebSocket.OPEN);
  });
});

describe("révocation en cours de connexion", () => {
  it("ferme avec 4003 au heartbeat suivant", async () => {
    await start();
    const { id, token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    const c = closed(ws);
    await pool.query("UPDATE agent_tokens SET revoked_at = now() WHERE id = $1", [id]);
    ws.send(JSON.stringify({ v: 1, type: "heartbeat" }));
    expect(await c).toBe(4003);
  });
});

const HEARTBEAT_FRAME = JSON.stringify({ v: 1, type: "heartbeat" });

describe("connexion morte (ping serveur) et journal des fermetures", () => {
  it("coupe une connexion qui ne répond pas aux pings, même si elle envoie des heartbeats", async () => {
    await start();
    const { token } = await agentToken();
    // autoPong désactivé : le client reste « vivant » (trames) mais ne répond plus au protocole.
    const ws = new WebSocket(`ws://127.0.0.1:${port}/agent/ws`, { headers: bearer(token), autoPong: false });
    sockets.push(ws);
    await opened(ws);
    const keepAlive = setInterval(() => ws.send(HEARTBEAT_FRAME), HEARTBEAT_MS / 4);
    try {
      expect(await closed(ws)).toBe(1006);
    } finally {
      clearInterval(keepAlive);
    }
    expect(logs).toContain("agent sans réponse au ping");
  });

  it("garde une connexion qui répond aux pings pendant plusieurs intervalles", async () => {
    await start();
    const { token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    let closedEarly = false;
    ws.once("close", () => (closedEarly = true));
    const keepAlive = setInterval(() => ws.send(HEARTBEAT_FRAME), HEARTBEAT_MS / 4);
    await new Promise((r) => setTimeout(r, HEARTBEAT_MS * 6));
    clearInterval(keepAlive);
    expect(closedEarly).toBe(false);
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("journalise la fermeture avec son code et sa durée, sans contenu de trame", async () => {
    await start();
    const { id, token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    ws.send(JSON.stringify({ v: 1, type: "heartbeat", secret: "contenu-a-ne-jamais-journaliser" }));
    ws.close(1000);
    await closed(ws);
    const line = await waitFor(async () => {
      const found = logs.split("\n").find((l) => l.includes("agent déconnecté"));
      return found ? (JSON.parse(found) as Record<string, unknown>) : undefined;
    }, "journal de fermeture");
    expect(line.code).toBe(1000);
    expect(line.tokenId).toBe(id);
    expect(typeof line.durationMs).toBe("number");
    expect(logs).not.toContain("contenu-a-ne-jamais-journaliser");
  });

  it("journalise le code 1006 quand la connexion est coupée sans fermeture", async () => {
    await start();
    const { token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    ws.terminate();
    const line = await waitFor(async () => {
      const found = logs.split("\n").find((l) => l.includes("agent déconnecté"));
      return found ? (JSON.parse(found) as Record<string, unknown>) : undefined;
    }, "journal de fermeture");
    expect(line.code).toBe(1006);
  });
});

describe("silence et trames invalides", () => {
  it("ferme avec 4002 après 3 intervalles sans aucune trame", async () => {
    await start();
    const { token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    const t0 = Date.now();
    expect(await closed(ws)).toBe(4002);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(HEARTBEAT_MS * 2);
  });

  it("ferme avec 1008 après 3 trames invalides d'affilée", async () => {
    await start();
    const { token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    const c = closed(ws);
    ws.send("pas du json {");
    ws.send(JSON.stringify({ v: 2, type: "heartbeat" }));
    ws.send(JSON.stringify({ v: 1, type: "inconnu" }));
    expect(await c).toBe(1008);
  });

  it("ferme avec 1009 une trame de plus de 4 Kio (pas de trame géante)", async () => {
    await start();
    const { token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    const c = closed(ws);
    ws.send(JSON.stringify({ v: 1, type: "heartbeat", pad: "x".repeat(8192) }));
    expect(await c).toBe(1009);
  });

  it("un flood de heartbeats laisse le serveur et la base disponibles", async () => {
    await start();
    const { id, token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    for (let i = 0; i < 500; i += 1) ws.send(JSON.stringify({ v: 1, type: "heartbeat" }));
    const res = await withTimeout(pool.query("SELECT last_heartbeat_at FROM agent_tokens WHERE id = $1", [id]), "db");
    expect(res.rowCount).toBe(1);
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("ignore une trame invalide isolée (connexion ouverte)", async () => {
    await start();
    const { id, token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    let closedCode: number | undefined;
    ws.once("close", (code) => (closedCode = code));
    ws.send("pas du json {");
    ws.send(JSON.stringify({ v: 1, type: "heartbeat" }));
    await waitFor(() => lastHeartbeat(id), "heartbeat après trame invalide");
    expect(closedCode).toBeUndefined();
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("remet le compteur à zéro après une trame valide (pas de 1008 pour 2+2 invalides)", async () => {
    await start();
    const { id, token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    let closedCode: number | undefined;
    ws.once("close", (code) => (closedCode = code));
    ws.send("x{");
    ws.send(JSON.stringify({ v: 9, type: "heartbeat" }));
    ws.send(JSON.stringify({ v: 1, type: "heartbeat" }));
    ws.send("y{");
    ws.send(JSON.stringify({ v: 1, type: "nimporte" }));
    ws.send(JSON.stringify({ v: 1, type: "heartbeat" }));
    await waitFor(() => lastHeartbeat(id), "heartbeat");
    await new Promise((r) => setTimeout(r, HEARTBEAT_MS));
    expect(closedCode).toBeUndefined();
  });
});

describe("journaux : pas de secret ni de contenu", () => {
  it.each(["info", "debug"])("ne journalise ni le token ni le contenu des trames (niveau %s)", async (level) => {
    await start(level);
    const { id, token } = await agentToken();
    const ws = connect("/agent/ws", bearer(token));
    await opened(ws);
    ws.send(JSON.stringify({ v: 1, type: "heartbeat", body: "SECRET-BODY-123456" }));
    ws.send(JSON.stringify({ v: 1, type: "inconnu", body: "SECRET-BODY-654321" }));
    ws.send("SECRET-BODY-RAW {");
    await waitFor(() => lastHeartbeat(id), "heartbeat");
    // un refus d'authentification avec un token connu ne doit pas non plus fuiter
    const other = connect(`/agent/ws?token=${token}`);
    await rejected(other);
    ws.close();
    await closed(ws);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs).not.toContain(token);
    expect(logs).not.toContain(token.slice("smsgw_agent_".length));
    expect(logs).not.toContain("SECRET-BODY");
  });
});

describe("token agent : format et stockage", () => {
  it("génère smsgw_agent_ + 32 octets en base64url", () => {
    const t = generateAgentToken();
    expect(t.startsWith("smsgw_agent_")).toBe(true);
    const rest = t.slice("smsgw_agent_".length);
    expect(rest).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(rest, "base64url")).toHaveLength(32);
  });

  it("génère des tokens différents", () => {
    expect(generateAgentToken()).not.toBe(generateAgentToken());
  });

  it("hache en SHA-256 hexadécimal de 64 caractères, de façon déterministe", () => {
    const h = hashAgentToken("smsgw_agent_exemple");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashAgentToken("smsgw_agent_exemple")).toBe(h);
    expect(hashAgentToken("smsgw_agent_autre")).not.toBe(h);
  });

  it("ne stocke que l'empreinte, jamais le token en clair", async () => {
    const { id, token } = await createAgentToken(pool, "s10e");
    expect(token.startsWith("smsgw_agent_")).toBe(true);
    const r = await pool.query<Record<string, unknown>>("SELECT * FROM agent_tokens WHERE id = $1", [id]);
    const row = r.rows[0]!;
    expect(row.token_hash ?? row.key_hash).toBe(hashAgentToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
  });
});
