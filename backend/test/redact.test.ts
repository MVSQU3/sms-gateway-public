import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe.each(["info", "debug"])("journalisation (LOG_LEVEL=%s)", (level) => {
  it("ne contient jamais les en-têtes authorization et x-api-key", async () => {
    let out = "";
    const stream = new Writable({
      write(chunk, _enc, cb) {
        out += chunk.toString();
        cb();
      },
    });
    app = buildApp({ ...loadConfig({ LOG_LEVEL: level }) }, stream);
    // Sonde : force la journalisation des en-têtes bruts pour prouver la rédaction.
    app.addHook("onRequest", async (req) => {
      req.log.info({ headers: req.headers }, "sonde en-têtes");
    });
    const res = await app.inject({
      method: "GET",
      url: "/health",
      headers: { authorization: "Bearer SECRET123", "x-api-key": "KEY456" },
    });
    expect(res.statusCode).toBe(200);
    expect(out.length).toBeGreaterThan(0);
    expect(out).not.toContain("SECRET123");
    expect(out).not.toContain("KEY456");
  });
});
