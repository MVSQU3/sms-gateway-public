import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("applique les valeurs par défaut quand l'environnement est vide", () => {
    expect(loadConfig({})).toEqual({
      port: 3000,
      host: "127.0.0.1",
      logLevel: "info",
      databaseUrl: undefined,
      rateLimitMax: 60,
      rateLimitWindowMs: 60000,
      authFailureMax: 60,
      agentHeartbeatMs: 30000,
      bodyRetentionMs: 86400000,
      unknownAfterMs: 600000,
      dailyLimit: 200,
      dailyLimitTz: "Europe/Paris",
    });
  });

  it("lit PORT, HOST, LOG_LEVEL et DATABASE_URL", () => {
    expect(
      loadConfig({ PORT: "8080", HOST: "0.0.0.0", LOG_LEVEL: "debug", DATABASE_URL: "postgres://u@h/db" }),
    ).toEqual({
      port: 8080,
      host: "0.0.0.0",
      logLevel: "debug",
      databaseUrl: "postgres://u@h/db",
      rateLimitMax: 60,
      rateLimitWindowMs: 60000,
      authFailureMax: 60,
      agentHeartbeatMs: 30000,
      bodyRetentionMs: 86400000,
      unknownAfterMs: 600000,
      dailyLimit: 200,
      dailyLimitTz: "Europe/Paris",
    });
  });

  it("accepte les bornes 1 et 65535", () => {
    expect(loadConfig({ PORT: "1" }).port).toBe(1);
    expect(loadConfig({ PORT: "65535" }).port).toBe(65535);
  });

  it.each(["abc", "", "12.5", "0", "-1", "65536", "NaN"])("refuse PORT invalide %j", (port) => {
    expect(() => loadConfig({ PORT: port })).toThrow(Error);
  });

  it("lit RATE_LIMIT_MAX et RATE_LIMIT_WINDOW_MS", () => {
    const c = loadConfig({ RATE_LIMIT_MAX: "5", RATE_LIMIT_WINDOW_MS: "1000" });
    expect(c.rateLimitMax).toBe(5);
    expect(c.rateLimitWindowMs).toBe(1000);
  });

  it("lit AGENT_HEARTBEAT_MS et rejette une valeur invalide", () => {
    expect(loadConfig({ AGENT_HEARTBEAT_MS: "5000" }).agentHeartbeatMs).toBe(5000);
    expect(() => loadConfig({ AGENT_HEARTBEAT_MS: "0" })).toThrow(/AGENT_HEARTBEAT_MS/);
  });

  it("lit DAILY_LIMIT (défaut 200) et DAILY_LIMIT_TZ (défaut Europe/Paris), rejette les valeurs invalides", () => {
    expect(loadConfig({}).dailyLimit).toBe(200);
    expect(loadConfig({}).dailyLimitTz).toBe("Europe/Paris");
    expect(loadConfig({ DAILY_LIMIT: "5" }).dailyLimit).toBe(5);
    expect(() => loadConfig({ DAILY_LIMIT: "0" })).toThrow(/DAILY_LIMIT/);
    expect(() => loadConfig({ DAILY_LIMIT_TZ: "Mars/Phobos" })).toThrow(/DAILY_LIMIT_TZ/);
  });

  it("lit UNKNOWN_AFTER_MS (défaut 600000)", () => {
    expect(loadConfig({}).unknownAfterMs).toBe(600000);
    expect(loadConfig({ UNKNOWN_AFTER_MS: "5000" }).unknownAfterMs).toBe(5000);
  });

  it.each(["abc", "", "1.5", "0", "-1", "NaN"])(
    "refuse UNKNOWN_AFTER_MS invalide %j en nommant la variable",
    (v) => {
      expect(() => loadConfig({ UNKNOWN_AFTER_MS: v })).toThrow(/UNKNOWN_AFTER_MS/);
    },
  );

  it("lit BODY_RETENTION_MS", () => {
    expect(loadConfig({ BODY_RETENTION_MS: "3600000" }).bodyRetentionMs).toBe(3600000);
  });

  it.each(["abc", "", "1.5", "0", "-1", "NaN"])(
    "refuse BODY_RETENTION_MS invalide %j en nommant la variable",
    (v) => {
      expect(() => loadConfig({ BODY_RETENTION_MS: v })).toThrow(/BODY_RETENTION_MS/);
    },
  );

  it.each(["abc", "", "1.5", "0", "-1", "NaN"])("refuse RATE_LIMIT_MAX invalide %j", (v) => {
    expect(() => loadConfig({ RATE_LIMIT_MAX: v })).toThrow(Error);
  });

  it.each(["abc", "", "1.5", "0", "-1", "NaN"])("refuse RATE_LIMIT_WINDOW_MS invalide %j", (v) => {
    expect(() => loadConfig({ RATE_LIMIT_WINDOW_MS: v })).toThrow(Error);
  });
});
