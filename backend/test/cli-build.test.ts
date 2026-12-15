import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type pg from "pg";
import { createPool, freshMigratedDatabase, testDatabaseUrl } from "./helpers/db.js";

// ADR 0017 : les outils de gestion des accès doivent tourner avec `node` dans l'image
// `runtime` (sans tsx). On compile comme `npm run build` et on lance le JS compilé.
let outDir: string;
let pool: pg.Pool;

function run(script: string, args: string[]): string {
  return execFileSync("node", [join(outDir, "cli", script), ...args], {
    env: { ...process.env, DATABASE_URL: testDatabaseUrl() },
    encoding: "utf8",
  });
}

beforeAll(() => {
  outDir = mkdtempSync(join(process.cwd(), ".tmp-cli-"));
  execFileSync(
    process.execPath,
    [join("node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.build.json", "--outDir", outDir],
    { stdio: "pipe" },
  );
  pool = createPool(testDatabaseUrl());
}, 120_000);
afterAll(async () => {
  await pool?.end();
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await freshMigratedDatabase(pool);
});

describe("outils compilés", () => {
  it("create-key crée une clé API, revoke-key la révoque", async () => {
    expect(run("create-key.js", ["prod"])).toContain("Clé créée");
    expect((await pool.query("SELECT 1 FROM api_keys WHERE revoked_at IS NULL")).rowCount).toBe(1);
    run("revoke-key.js", ["api", "prod"]);
    expect((await pool.query("SELECT 1 FROM api_keys WHERE revoked_at IS NULL")).rowCount).toBe(0);
  });

  it("create-agent-token crée un token d'agent", async () => {
    expect(run("create-agent-token.js", ["tel"])).toBeTruthy();
    expect((await pool.query("SELECT 1 FROM agent_tokens")).rowCount).toBe(1);
  });
});
