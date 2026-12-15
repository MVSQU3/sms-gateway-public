import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe("GET /health", () => {
  it("répond 200 avec {\"status\":\"ok\"}", async () => {
    app = buildApp({ ...loadConfig({}), logLevel: "silent" });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("répond 404 sur une route inconnue", async () => {
    app = buildApp({ ...loadConfig({}), logLevel: "silent" });
    const res = await app.inject({ method: "GET", url: "/inconnue" });
    expect(res.statusCode).toBe(404);
  });
});
