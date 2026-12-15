import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import { runner } from "node-pg-migrate";
import { fileURLToPath } from "node:url";
import {
  columnNames,
  createPool,
  freshMigratedDatabase,
  insertApiKey,
  resetDatabase,
  runMigrations,
  tableNames,
  testDatabaseUrl,
} from "./helpers/db.js";

let pool: pg.Pool;

beforeAll(() => {
  pool = createPool(testDatabaseUrl());
});

afterAll(async () => {
  await pool?.end();
});

async function insertMessage(
  apiKeyId: string,
  overrides: { to?: string; status?: string; key?: string; body?: string | null } = {},
) {
  return pool.query(
    "INSERT INTO messages (to_number, body, status, idempotency_key, api_key_id) VALUES ($1, $2, COALESCE($3, 'PENDING'), $4, $5)",
    [
      overrides.to ?? "+33612345678",
      overrides.body === undefined ? "bonjour" : overrides.body,
      overrides.status ?? null,
      overrides.key ?? "cle-1",
      apiKeyId,
    ],
  );
}

describe("migrations : application et rejouabilité", () => {
  beforeEach(async () => {
    await resetDatabase(pool);
  });

  it("crée les tables messages et api_keys sur une base vierge", async () => {
    await runMigrations(testDatabaseUrl(), "up");
    const tables = await tableNames(pool);
    expect(tables).toContain("messages");
    expect(tables).toContain("api_keys");
  });

  it("crée toutes les colonnes prévues", async () => {
    await runMigrations(testDatabaseUrl(), "up");
    expect((await columnNames(pool, "messages")).sort()).toEqual(
      [
        "id", "to_number", "body", "status", "failure_reason", "idempotency_key",
        "api_key_id", "created_at", "updated_at", "sent_at", "delivered_at",
      ].sort(),
    );
    expect((await columnNames(pool, "api_keys")).sort()).toEqual(
      ["id", "key_hash", "label", "created_at", "revoked_at"].sort(),
    );
  });

  it("rejouer la migration une deuxième fois ne provoque aucune erreur", async () => {
    await runMigrations(testDatabaseUrl(), "up");
    await expect(runMigrations(testDatabaseUrl(), "up")).resolves.toBeUndefined();
    expect(await tableNames(pool)).toContain("messages");
  });

  it("le cycle down puis up fonctionne et retire puis recrée les tables", async () => {
    await runMigrations(testDatabaseUrl(), "up");
    await runMigrations(testDatabaseUrl(), "down");
    const afterDown = await tableNames(pool);
    expect(afterDown).not.toContain("messages");
    expect(afterDown).not.toContain("api_keys");
    await runMigrations(testDatabaseUrl(), "up");
    const afterUp = await tableNames(pool);
    expect(afterUp).toContain("messages");
    expect(afterUp).toContain("api_keys");
  });
});

describe("schéma : contraintes", () => {
  beforeEach(async () => {
    await freshMigratedDatabase(pool);
  });

  it("refuse deux messages avec la même paire (api_key_id, idempotency_key) : erreur 23505", async () => {
    const keyId = await insertApiKey(pool);
    await insertMessage(keyId, { key: "doublon" });
    await expect(insertMessage(keyId, { key: "doublon" })).rejects.toMatchObject({ code: "23505" });
  });

  it("accepte la même idempotency_key pour deux api_key_id différents", async () => {
    const a = await insertApiKey(pool);
    const b = await insertApiKey(pool);
    await insertMessage(a, { key: "meme-cle" });
    await expect(insertMessage(b, { key: "meme-cle" })).resolves.toBeDefined();
  });

  it("refuse un statut inconnu", async () => {
    const keyId = await insertApiKey(pool);
    await expect(insertMessage(keyId, { status: "LOST" })).rejects.toMatchObject({ code: "23514" });
  });

  it.each(["PENDING", "PROCESSING", "SENT", "DELIVERED", "FAILED", "UNKNOWN"])("accepte le statut %s", async (status) => {
    const keyId = await insertApiKey(pool);
    await expect(insertMessage(keyId, { status })).resolves.toBeDefined();
  });

  it.each([
    ["sans le +", "33612345678"],
    ["7 chiffres", "+1234567"],
    ["16 chiffres", "+1234567890123456"],
    ["premier chiffre 0", "+0612345678"],
    ["avec des lettres", "+3361234abcd"],
  ])("refuse un numéro hors E.164 (%s)", async (_nom, numero) => {
    const keyId = await insertApiKey(pool);
    await expect(insertMessage(keyId, { to: numero })).rejects.toMatchObject({ code: "23514" });
  });

  it("accepte les numéros E.164 de 8 et 15 chiffres", async () => {
    const keyId = await insertApiKey(pool);
    await insertMessage(keyId, { to: "+12345678", key: "k8" });
    await expect(insertMessage(keyId, { to: "+123456789012345", key: "k15" })).resolves.toBeDefined();
  });

  it("accepte un corps de message NULL (purge)", async () => {
    const keyId = await insertApiKey(pool);
    await expect(insertMessage(keyId, { body: null })).resolves.toBeDefined();
  });

  it("applique le statut PENDING par défaut et renseigne les dates de création", async () => {
    const keyId = await insertApiKey(pool);
    await pool.query(
      "INSERT INTO messages (to_number, idempotency_key, api_key_id) VALUES ('+33612345678', 'defaut', $1)",
      [keyId],
    );
    const res = await pool.query("SELECT status, created_at, updated_at, sent_at, delivered_at FROM messages");
    expect(res.rows[0].status).toBe("PENDING");
    expect(res.rows[0].created_at).toBeInstanceOf(Date);
    expect(res.rows[0].updated_at).toBeInstanceOf(Date);
    expect(res.rows[0].sent_at).toBeNull();
    expect(res.rows[0].delivered_at).toBeNull();
  });

  it("refuse deux clés d'API avec le même key_hash", async () => {
    await insertApiKey(pool, "meme-hash");
    await expect(insertApiKey(pool, "meme-hash")).rejects.toMatchObject({ code: "23505" });
  });

  it("refuse un message dont api_key_id n'existe pas (clé étrangère)", async () => {
    await expect(insertMessage("00000000-0000-0000-0000-000000000000")).rejects.toMatchObject({
      code: "23503",
    });
  });

  it("refuse un message sans api_key_id (NOT NULL)", async () => {
    await expect(
      pool.query(
        "INSERT INTO messages (to_number, idempotency_key, api_key_id) VALUES ('+33612345678', 'k', NULL)",
      ),
    ).rejects.toMatchObject({ code: "23502" });
  });
});

/** Annule les n dernières migrations (runMigrations "down" les annule toutes). */
async function downSteps(n: number): Promise<void> {
  await runner({
    databaseUrl: testDatabaseUrl(),
    dir: fileURLToPath(new URL("../migrations", import.meta.url)),
    direction: "down",
    count: n,
    migrationsTable: "pgmigrations",
    log: () => {},
  });
}

describe("migration agent-schema : table agent_tokens", () => {
  beforeEach(async () => {
    await freshMigratedDatabase(pool);
  });

  it("crée agent_tokens avec les colonnes prévues", async () => {
    expect((await columnNames(pool, "agent_tokens")).sort()).toEqual(
      ["id", "token_hash", "label", "created_at", "revoked_at", "last_heartbeat_at"].sort(),
    );
  });

  it("refuse deux jetons d'agent avec le même token_hash : erreur 23505", async () => {
    await pool.query("INSERT INTO agent_tokens (token_hash, label) VALUES ('h', 'a')");
    await expect(
      pool.query("INSERT INTO agent_tokens (token_hash, label) VALUES ('h', 'b')"),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("refuse un token_hash NULL", async () => {
    await expect(
      pool.query("INSERT INTO agent_tokens (token_hash, label) VALUES (NULL, 'a')"),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("laisse revoked_at et last_heartbeat_at nuls et renseigne created_at par défaut", async () => {
    await pool.query("INSERT INTO agent_tokens (token_hash, label) VALUES ('h', 'a')");
    const res = await pool.query("SELECT created_at, revoked_at, last_heartbeat_at FROM agent_tokens");
    expect(res.rows[0].created_at).toBeInstanceOf(Date);
    expect(res.rows[0].revoked_at).toBeNull();
    expect(res.rows[0].last_heartbeat_at).toBeNull();
  });
});

describe("migration agent-schema : rejouabilité et Down", () => {
  beforeEach(async () => {
    await freshMigratedDatabase(pool);
  });

  it("le Down supprime agent_tokens et le Up suivant la recrée", async () => {
    await downSteps(2);
    expect(await tableNames(pool)).not.toContain("agent_tokens");
    expect(await tableNames(pool)).toContain("messages");
    await runMigrations(testDatabaseUrl(), "up");
    expect(await tableNames(pool)).toContain("agent_tokens");
  });

  it("après le Down, PROCESSING est de nouveau refusé (23514)", async () => {
    await downSteps(2);
    const keyId = await insertApiKey(pool);
    await expect(insertMessage(keyId, { status: "PROCESSING" })).rejects.toMatchObject({ code: "23514" });
  });

  it("le Down réécrit les messages PROCESSING en FAILED sans erreur et les conserve après down+up", async () => {
    const keyId = await insertApiKey(pool);
    await insertMessage(keyId, { status: "PROCESSING", key: "en-cours" });
    await insertMessage(keyId, { status: "SENT", key: "envoye" });
    await expect(downSteps(2)).resolves.toBeUndefined();
    await runMigrations(testDatabaseUrl(), "up");
    const res = await pool.query("SELECT idempotency_key, status FROM messages ORDER BY idempotency_key");
    expect(res.rows).toEqual([
      { idempotency_key: "en-cours", status: "FAILED" },
      { idempotency_key: "envoye", status: "SENT" },
    ]);
  });

  it("rejouer le Up une deuxième fois ne provoque aucune erreur", async () => {
    await expect(runMigrations(testDatabaseUrl(), "up")).resolves.toBeUndefined();
  });
});

describe("migration unknown-status : statut UNKNOWN", () => {
  beforeEach(async () => {
    await freshMigratedDatabase(pool);
  });

  it("le Up accepte le statut UNKNOWN et refuse toujours un statut inconnu", async () => {
    const keyId = await insertApiKey(pool);
    await expect(insertMessage(keyId, { status: "UNKNOWN", key: "u" })).resolves.toBeDefined();
    await expect(insertMessage(keyId, { status: "LOST", key: "l" })).rejects.toMatchObject({ code: "23514" });
  });

  it("le Down refuse de nouveau UNKNOWN (23514) mais garde PROCESSING", async () => {
    await downSteps(1);
    const keyId = await insertApiKey(pool);
    await expect(insertMessage(keyId, { status: "UNKNOWN", key: "u" })).rejects.toMatchObject({ code: "23514" });
    await expect(insertMessage(keyId, { status: "PROCESSING", key: "p" })).resolves.toBeDefined();
  });

  it("le Down réécrit les UNKNOWN en FAILED en conservant le motif et les autres lignes", async () => {
    const keyId = await insertApiKey(pool);
    await insertMessage(keyId, { status: "UNKNOWN", key: "inconnu", body: null });
    await pool.query("UPDATE messages SET failure_reason = 'RADIO_OFF' WHERE idempotency_key = 'inconnu'");
    await insertMessage(keyId, { status: "SENT", key: "envoye" });
    await expect(downSteps(1)).resolves.toBeUndefined();
    const res = await pool.query(
      "SELECT idempotency_key, status, failure_reason FROM messages ORDER BY idempotency_key",
    );
    expect(res.rows).toEqual([
      { idempotency_key: "envoye", status: "SENT", failure_reason: null },
      { idempotency_key: "inconnu", status: "FAILED", failure_reason: "RADIO_OFF" },
    ]);
  });

  it("le cycle Down puis Up est rejouable sans erreur", async () => {
    await downSteps(1);
    await runMigrations(testDatabaseUrl(), "up");
    await expect(runMigrations(testDatabaseUrl(), "up")).resolves.toBeUndefined();
    const keyId = await insertApiKey(pool);
    await expect(insertMessage(keyId, { status: "UNKNOWN", key: "u" })).resolves.toBeDefined();
  });
});
