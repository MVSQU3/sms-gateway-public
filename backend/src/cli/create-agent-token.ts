import { createAgentToken } from "../agent.js";
import { createPool } from "../db.js";

// Usage : npm run create-agent-token -- <label>   (DATABASE_URL requise)
// Le token n'est affiché qu'une fois ; seule son empreinte SHA-256 est stockée (ADR 0009).
const label = process.argv[2]?.trim();
const url = process.env.DATABASE_URL;
if (!label) {
  console.error("Usage : npm run create-agent-token -- <label>");
  process.exit(1);
}
if (!url) {
  console.error("DATABASE_URL est requise");
  process.exit(1);
}
const pool = createPool(url);
try {
  const { id, token } = await createAgentToken(pool, label);
  console.log(`Token agent créé (id ${id}). Conservez-le, il ne sera plus affiché :\n${token}`);
} finally {
  await pool.end();
}
