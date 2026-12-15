import { fileURLToPath } from "node:url";
import pg from "pg";
import { runner } from "node-pg-migrate";

const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * Sans écouteur « error », une connexion inactive qui tombe (redémarrage de Postgres, coupure réseau)
 * fait lever une exception non gérée et arrête le processus. Le pool rouvre une connexion au besoin.
 */
export function createPool(databaseUrl: string, onError: (err: Error) => void = () => {}): pg.Pool {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  pool.on("error", onError);
  return pool;
}

/** "up" applique les migrations en attente ; "down" les annule toutes. */
export async function runMigrations(databaseUrl: string, direction: "up" | "down"): Promise<void> {
  await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction,
    count: Infinity,
    migrationsTable: "pgmigrations",
    log: () => {},
  });
}
