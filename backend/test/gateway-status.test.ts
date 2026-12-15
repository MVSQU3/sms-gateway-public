import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createAgentToken } from "../src/agent.js";
import { createPool, createTestKey, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

const URL_STATUS = "/api/v1/gateway/status";
/**
 * Intervalle volontairement grand : la socket n'est pas fermée pour silence pendant un test, et le
 * seuil (3 intervalles = 180 s) laisse de larges marges. L'ancienneté est datée en base.
 */
const HEARTBEAT_MS = 60_000;
const WAIT_MS = 3000;
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

let pool: pg.Pool;
let app: FastifyInstance | undefined;
let port = 0;
let apiKey = "";
let apiKeyId = "";
const sockets: WebSocket[] = [];

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
  ({ id: apiKeyId, key: apiKey } = await createTestKey(pool));
});
afterEach(async () => {
  await stop();
});

async function start(env: Record<string, string> = {}): Promise<FastifyInstance> {
  const config = loadConfig({
    AGENT_HEARTBEAT_MS: String(HEARTBEAT_MS),
    RATE_LIMIT_MAX: "10000",
    LOG_LEVEL: "silent",
    ...env,
  });
  app = (buildApp as (...a: unknown[]) => FastifyInstance)(config, undefined, pool);
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as { port: number }).port;
  return app;
}

async function stop(): Promise<void> {
  for (const s of sockets) s.terminate();
  sockets.length = 0;
  await app?.close();
  app = undefined;
}

function withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timeout : ${what}`)), WAIT_MS)),
  ]);
}

const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

/** Ouvre la connexion de l'agent et attend l'ouverture. */
async function connectAgent(token: string): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/agent/ws`, { headers: bearer(token) });
  sockets.push(ws);
  await withTimeout(
    new Promise<void>((res, rej) => {
      ws.once("open", () => res());
      ws.once("error", rej);
    }),
    "open",
  );
  return ws;
}

function closed(ws: WebSocket): Promise<number> {
  return withTimeout(new Promise<number>((res) => ws.once("close", (code) => res(code))), "close");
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

/** Envoie un heartbeat et attend son enregistrement en base (token sans heartbeat préalable). */
async function sendHeartbeat(ws: WebSocket, id: string): Promise<Date> {
  ws.send(JSON.stringify({ v: 1, type: "heartbeat" }));
  return waitFor(() => lastHeartbeat(id), "last_heartbeat_at");
}

/** Agent connecté dont le premier heartbeat est enregistré. */
async function liveAgent(label = "s10e"): Promise<{ id: string; token: string; ws: WebSocket }> {
  const { id, token } = await createAgentToken(pool, label);
  const ws = await connectAgent(token);
  await sendHeartbeat(ws, id);
  return { id, token, ws };
}

async function ageHeartbeat(id: string, seconds: number): Promise<void> {
  await pool.query("UPDATE agent_tokens SET last_heartbeat_at = now() - make_interval(secs => $2) WHERE id = $1", [
    id,
    seconds,
  ]);
}

async function setHeartbeat(id: string, iso: string): Promise<void> {
  await pool.query("UPDATE agent_tokens SET last_heartbeat_at = $2 WHERE id = $1", [id, iso]);
}

function get(headers: Record<string, string> = bearer(apiKey)) {
  return app!.inject({ method: "GET", url: URL_STATUS, headers });
}

interface Status {
  connected: boolean;
  lastHeartbeat: string | null;
}

async function status(): Promise<Status> {
  const res = await get();
  expect(res.statusCode).toBe(200);
  // dailySent / dailyLimit sont couverts par daily-limit.test.ts : ici on isole l'état de l'agent.
  const { connected, lastHeartbeat } = res.json() as Status;
  return { connected, lastHeartbeat };
}

describe("GET /api/v1/gateway/status : forme de la réponse", () => {
  it("répond 200 avec exactement connected=false et lastHeartbeat=null quand aucun agent n'existe", async () => {
    await start();
    expect(await status()).toEqual({ connected: false, lastHeartbeat: null });
  });

  it("répond connected=true et la date ISO 8601 du heartbeat quand l'agent est connecté et actif", async () => {
    await start();
    const { id } = await liveAgent();
    const body = await status();
    expect(Object.keys(body).sort()).toEqual(["connected", "lastHeartbeat"]);
    expect(body.connected).toBe(true);
    expect(body.lastHeartbeat).toMatch(ISO_8601);
    expect(new Date(body.lastHeartbeat!).getTime()).toBe((await lastHeartbeat(id))!.getTime());
  });

  it("n'expose ni dailySent ni dailyLimit", async () => {
    await start();
    await liveAgent();
    const body = await status();
    expect(body).not.toHaveProperty("dailySent");
    expect(body).not.toHaveProperty("dailyLimit");
  });
});

describe("connexion sans heartbeat récent", () => {
  it("répond connected=false pour un agent connecté qui n'a encore envoyé aucun heartbeat", async () => {
    await start();
    const { token } = await createAgentToken(pool, "s10e");
    const ws = await connectAgent(token);
    expect(await status()).toEqual({ connected: false, lastHeartbeat: null });
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("répond connected=false pour un agent connecté dont le seul heartbeat enregistré est ancien", async () => {
    await start();
    const { id, token } = await createAgentToken(pool, "s10e");
    await setHeartbeat(id, "2020-01-02T03:04:05.678Z");
    await connectAgent(token);
    expect(await status()).toEqual({ connected: false, lastHeartbeat: "2020-01-02T03:04:05.678Z" });
  });

  it("ne se fie pas au heartbeat récent d'un autre token que celui de l'agent connecté (aucun heartbeat)", async () => {
    await start();
    const other = await createAgentToken(pool, "autre");
    await ageHeartbeat(other.id, 1);
    const { token } = await createAgentToken(pool, "s10e");
    await connectAgent(token);
    const body = await status();
    expect(body.connected).toBe(false);
    expect(new Date(body.lastHeartbeat!).getTime()).toBe((await lastHeartbeat(other.id))!.getTime());
  });

  it("ne se fie pas au heartbeat récent d'un autre token quand celui de l'agent connecté est trop ancien", async () => {
    await start();
    const { id } = await liveAgent();
    await ageHeartbeat(id, 600);
    const other = await createAgentToken(pool, "autre");
    await ageHeartbeat(other.id, 1);
    expect((await status()).connected).toBe(false);
  });
});

describe("lastHeartbeat : le plus récent en base", () => {
  it("renvoie le plus récent de tous les tokens, y compris révoqués, en ignorant ceux sans heartbeat", async () => {
    await start();
    const old = await createAgentToken(pool, "ancien");
    const newest = await createAgentToken(pool, "recent-revoque");
    const middle = await createAgentToken(pool, "milieu");
    await createAgentToken(pool, "jamais");
    await setHeartbeat(old.id, "2020-01-01T00:00:00.000Z");
    await setHeartbeat(newest.id, "2022-03-04T05:06:07.890Z");
    await setHeartbeat(middle.id, "2021-01-01T00:00:00.000Z");
    await pool.query("UPDATE agent_tokens SET revoked_at = now() WHERE id = $1", [newest.id]);
    expect(await status()).toEqual({ connected: false, lastHeartbeat: "2022-03-04T05:06:07.890Z" });
  });

  it("renvoie null quand des tokens existent mais qu'aucun n'a de heartbeat", async () => {
    await start();
    await createAgentToken(pool, "un");
    await createAgentToken(pool, "deux");
    expect(await status()).toEqual({ connected: false, lastHeartbeat: null });
  });

  it("conserve lastHeartbeat après la déconnexion de l'agent, avec connected=false", async () => {
    await start();
    const { ws } = await liveAgent();
    const before = await status();
    expect(before.connected).toBe(true);
    const done = closed(ws);
    ws.close();
    await done;
    const after = await waitFor(async () => {
      const s = await status();
      return s.connected ? null : s;
    }, "connected=false après déconnexion");
    expect(after).toEqual({ connected: false, lastHeartbeat: before.lastHeartbeat });
  });

  it("répond connected=false après une coupure brutale de la connexion", async () => {
    await start();
    const { ws } = await liveAgent();
    expect((await status()).connected).toBe(true);
    ws.terminate();
    await waitFor(async () => !(await status()).connected, "connected=false après coupure");
  });

  it("conserve lastHeartbeat après le redémarrage de l'application", async () => {
    await start();
    await liveAgent();
    const before = await status();
    expect(before.lastHeartbeat).toMatch(ISO_8601);
    await stop();
    await start();
    expect(await status()).toEqual({ connected: false, lastHeartbeat: before.lastHeartbeat });
  });
});

describe("heartbeat trop ancien ou token révoqué", () => {
  it("reste connected=true tant que le heartbeat a moins de 3 intervalles (150 s pour un intervalle de 60 s)", async () => {
    await start();
    const { id } = await liveAgent();
    await ageHeartbeat(id, 150);
    expect((await status()).connected).toBe(true);
  });

  it("répond connected=false au-delà de 3 intervalles (210 s pour 60 s), même connexion ouverte", async () => {
    await start();
    const { id, ws } = await liveAgent();
    await ageHeartbeat(id, 210);
    const body = await status();
    expect(body.connected).toBe(false);
    expect(new Date(body.lastHeartbeat!).getTime()).toBe((await lastHeartbeat(id))!.getTime());
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });

  it("répond connected=false dès la révocation du token, avant tout nouveau heartbeat", async () => {
    await start();
    const { id, ws } = await liveAgent();
    const before = await status();
    expect(before.connected).toBe(true);
    await pool.query("UPDATE agent_tokens SET revoked_at = now() WHERE id = $1", [id]);
    expect(await status()).toEqual({ connected: false, lastHeartbeat: before.lastHeartbeat });
    expect(ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe("remplacement de la connexion", () => {
  it("juge l'état sur la connexion qui a remplacé la précédente", async () => {
    await start();
    const first = await liveAgent("premier");
    const firstClosed = closed(first.ws);
    const second = await createAgentToken(pool, "second");
    const ws = await connectAgent(second.token);
    expect(await firstClosed).toBe(4001);
    // le heartbeat récent de l'ancien agent ne compte plus
    expect((await status()).connected).toBe(false);
    await sendHeartbeat(ws, second.id);
    expect((await status()).connected).toBe(true);
  });
});

describe("le délai suit AGENT_HEARTBEAT_MS", () => {
  it.each([
    { intervalMs: "60000", connected: true },
    { intervalMs: "20000", connected: false },
  ])(
    "avec un heartbeat vieux de 100 s et un intervalle de $intervalMs ms, connected=$connected",
    async ({ intervalMs, connected }) => {
      await start({ AGENT_HEARTBEAT_MS: intervalMs });
      const { id } = await liveAgent();
      await ageHeartbeat(id, 100);
      expect((await status()).connected).toBe(connected);
    },
  );
});

describe("accès protégé par la clé API", () => {
  it("accepte la clé API dans l'en-tête X-API-Key", async () => {
    await start();
    expect((await get({ "x-api-key": apiKey })).statusCode).toBe(200);
  });

  it("refuse (401) une requête sans clé ou avec une clé inconnue", async () => {
    await start();
    expect((await get()).statusCode).toBe(200);
    for (const headers of [{}, bearer("smsgw_inconnue")]) {
      const res = await get(headers);
      expect(res.statusCode).toBe(401);
      expect(res.headers["www-authenticate"]).toBe("Bearer");
      expect(res.json()).toEqual({ error: expect.any(String) });
    }
  });

  it("refuse (401) une clé API révoquée", async () => {
    await start();
    expect((await get()).statusCode).toBe(200);
    await pool.query("UPDATE api_keys SET revoked_at = now() WHERE id = $1", [apiKeyId]);
    expect((await get()).statusCode).toBe(401);
  });

  it("refuse (401) un token agent valide à la place de la clé API", async () => {
    await start();
    const { token } = await liveAgent();
    expect((await get()).statusCode).toBe(200);
    expect((await get(bearer(token))).statusCode).toBe(401);
    expect((await get({ "x-api-key": token })).statusCode).toBe(401);
  });

  it("répond 429 avec Retry-After au-delà de la limite de débit", async () => {
    await start({ RATE_LIMIT_MAX: "1", RATE_LIMIT_WINDOW_MS: "60000" });
    expect((await get()).statusCode).toBe(200);
    const res = await get();
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
    expect(res.json()).toEqual({ error: expect.any(String) });
  });
});

describe("erreur de base de données", () => {
  it("répond 500 avec un corps générique, sans détail de l'erreur", async () => {
    await start();
    expect((await get()).statusCode).toBe(200);
    // L'authentification (api_keys) fonctionne encore ; seule la lecture de l'état échoue.
    await pool.query("ALTER TABLE agent_tokens RENAME TO agent_tokens_indisponible");
    const res = await get();
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: "Erreur interne" });
    expect(res.body).not.toContain("agent_tokens");
  });
});
