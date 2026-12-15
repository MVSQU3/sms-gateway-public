import type pg from "pg";
import { generateApiKey, hashApiKey } from "../../src/auth.js";
import { createPool, runMigrations } from "../../src/db.js";

try {
  process.loadEnvFile(".env");
} catch {
  // .env absent : on se rabat sur l'environnement du processus
}

/**
 * Garde-fou : les tests exécutent DROP SCHEMA public CASCADE. On refuse toute URL
 * identique à DATABASE_URL ou dont la base ne se termine pas par `_test`.
 */
export function assertSafeTestDatabaseUrl(url: string | undefined, databaseUrl?: string): string {
  if (!url) {
    throw new Error("TEST_DATABASE_URL est absente (à définir dans backend/.env ou l'environnement)");
  }
  if (databaseUrl !== undefined && url === databaseUrl) {
    throw new Error("TEST_DATABASE_URL est identique à DATABASE_URL : refus de vider cette base");
  }
  let dbName: string;
  try {
    dbName = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    throw new Error("TEST_DATABASE_URL n'est pas une URL valide");
  }
  if (!dbName.endsWith("_test")) {
    throw new Error("Le nom de la base de TEST_DATABASE_URL doit se terminer par _test : refus de la vider");
  }
  return url;
}

export function testDatabaseUrl(): string {
  return assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL);
}

/** Remet la base à zéro (schéma public recréé), sans appliquer les migrations. */
export async function resetDatabase(pool: pg.Pool): Promise<void> {
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE");
  await pool.query("CREATE SCHEMA public");
}

/** Base vierge + migrations appliquées. */
export async function freshMigratedDatabase(pool: pg.Pool): Promise<void> {
  await resetDatabase(pool);
  await runMigrations(testDatabaseUrl(), "up");
}

export { createPool, runMigrations };

export async function insertApiKey(
  pool: pg.Pool,
  keyHash = `hash-${Math.random().toString(36).slice(2)}`,
): Promise<string> {
  const res = await pool.query<{ id: string }>(
    "INSERT INTO api_keys (key_hash, label) VALUES ($1, 'test') RETURNING id",
    [keyHash],
  );
  return res.rows[0]!.id;
}

/** Crée une vraie clé API : seule l'empreinte est stockée, la clé en clair est renvoyée au test. */
export async function createTestKey(pool: pg.Pool, label = "test"): Promise<{ id: string; key: string }> {
  const key = generateApiKey();
  const res = await pool.query<{ id: string }>(
    "INSERT INTO api_keys (key_hash, label) VALUES ($1, $2) RETURNING id",
    [hashApiKey(key), label],
  );
  return { id: res.rows[0]!.id, key };
}

export async function tableNames(pool: pg.Pool): Promise<string[]> {
  const res = await pool.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  );
  return res.rows.map((r) => r.table_name);
}

export async function columnNames(pool: pg.Pool, table: string): Promise<string[]> {
  const res = await pool.query<{ column_name: string }>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
    [table],
  );
  return res.rows.map((r) => r.column_name);
}
