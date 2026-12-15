import { createApiKey } from "../auth.js";
import { createPool } from "../db.js";

// Usage : npm run create-key -- <label>   (DATABASE_URL requise)
// La clé n'est affichée qu'une fois ; seule son empreinte SHA-256 est stockée.
const label = process.argv[2]?.trim();
const url = process.env.DATABASE_URL;
if (!label) {
  console.error("Usage : npm run create-key -- <label>");
  process.exit(1);
}
if (!url) {
  console.error("DATABASE_URL est requise");
  process.exit(1);
}
const pool = createPool(url);
try {
  const { id, key } = await createApiKey(pool, label);
  console.log(`Clé créée (id ${id}). Conservez-la, elle ne sera plus affichée :\n${key}`);
} finally {
  await pool.end();
}
