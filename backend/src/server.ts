import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool } from "./db.js";

const config = loadConfig(process.env);
// Journal : code et message de l'erreur seulement, jamais l'URL de la base ni un contenu de message.
const pool = config.databaseUrl
  ? createPool(config.databaseUrl, (err) => {
      app.log.error({ code: (err as NodeJS.ErrnoException).code }, `connexion inactive de la base perdue : ${err.message}`);
    })
  : undefined;
const app = buildApp(config, undefined, pool);
app.addHook("onClose", async () => {
  await pool?.end();
});

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
