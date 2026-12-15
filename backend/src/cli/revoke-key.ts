import { createPool } from "../db.js";
import { revokeAgentTokens, revokeApiKeys } from "../revoke.js";

// Usage : npm run revoke-key -- <api|agent> <label>   (DATABASE_URL requise)
// Révoque par libellé (celui donné à create-key / create-agent-token) ; aucun secret en argument.
const kind = process.argv[2];
const label = process.argv[3]?.trim();
const url = process.env.DATABASE_URL;
if ((kind !== "api" && kind !== "agent") || !label) {
  console.error("Usage : npm run revoke-key -- <api|agent> <label>");
  process.exit(1);
}
if (!url) {
  console.error("DATABASE_URL est requise");
  process.exit(1);
}
const pool = createPool(url);
try {
  const n = kind === "api" ? await revokeApiKeys(pool, label) : await revokeAgentTokens(pool, label);
  console.log(n === 0 ? `Aucune ${kind === "api" ? "clé API" : "token agent"} active pour « ${label} ».` : `${n} révoqué(s) pour « ${label} ».`);
} finally {
  await pool.end();
}
