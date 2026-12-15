// Client réel (fetch natif) contre un serveur HTTP local simulé : aucun SMS, aucune base.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SmsGatewayClient, SmsGatewayError } from "sms-gateway-client";
import { startMockGateway, type MockGateway } from "../examples/mock-gateway.js";
import { main, sendOtp } from "../examples/basic.js";

let mock: MockGateway;
beforeAll(async () => { mock = await startMockGateway({ apiKey: "smsgw_test", dailyLimit: 3 }); });
afterAll(async () => { await mock.close(); });

const make = (extra = {}) => new SmsGatewayClient({ baseUrl: mock.url, apiKey: "smsgw_test", ...extra });

describe("parcours complet", () => {
  it("envoi idempotent, suivi jusqu'à DELIVERED, historique, état", async () => {
    const sms = make();
    const input = { to: "+22501020304", message: "Votre code est 123456", idempotencyKey: "it-1" };
    const a = await sms.sendMessage(input);
    const b = await sms.sendMessage(input); // rejeu : même clé
    expect(b.messageId).toBe(a.messageId);
    expect(mock.messages.size).toBe(1);

    const r = await sms.waitForMessage(a.messageId, { intervalMs: 100, maxIntervalMs: 100, timeoutMs: 5000 });
    expect(r).toMatchObject({ settled: true, delivered: true });

    const page = await sms.listMessages({ status: "DELIVERED", limit: 10 });
    expect(page.items.map((m) => m.messageId)).toContain(a.messageId);
    expect((await sms.getGatewayStatus()).dailyLimit).toBe(3);
  });

  it("conflit d'idempotence (409) et clé API invalide (401)", async () => {
    const sms = make();
    await sms.sendMessage({ to: "+22501020305", message: "a", idempotencyKey: "it-2" });
    const conflict = await sms.sendMessage({ to: "+22501020399", message: "a", idempotencyKey: "it-2" }).catch((e: unknown) => e);
    expect((conflict as SmsGatewayError).isIdempotencyConflict).toBe(true);
    const bad = await make({ apiKey: "smsgw_mauvaise" }).getGatewayStatus().catch((e: unknown) => e);
    expect((bad as SmsGatewayError).isAuthError).toBe(true);
  });

  it("X-API-Key fonctionne de bout en bout", async () => {
    expect((await make({ authHeader: "x-api-key" }).getGatewayStatus()).connected).toBe(true);
  });

  it("quota quotidien : 429 DAILY_LIMIT avec Retry-After", async () => {
    const sms = make();
    await sms.sendMessage({ to: "+22501020306", message: "a", idempotencyKey: "it-3" });
    const err = (await sms.sendMessage({ to: "+22501020307", message: "a", idempotencyKey: "it-4" }).catch((e: unknown) => e)) as SmsGatewayError;
    expect(err).toMatchObject({ httpStatus: 429, code: "DAILY_LIMIT", retryAfterSeconds: 3600 });
    expect(err.isDailyLimit).toBe(true);
  });

  it("le texte du SMS n'apparaît ni dans l'URL ni dans les en-têtes", async () => {
    const sms = make();
    await sms.getMessage([...mock.messages.keys()][0]!);
    const dump = JSON.stringify(mock.requests);
    expect(dump).not.toContain("Votre code");
  });
});

describe("transport réel", () => {
  it("délai dépassé sur un serveur muet", async () => {
    const srv = createServer(() => { /* ne répond jamais */ });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const t0 = Date.now();
    const err = (await new SmsGatewayClient({ baseUrl: url, apiKey: "k", timeoutMs: 150 }).getGatewayStatus().catch((e: unknown) => e)) as SmsGatewayError;
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
    expect(err.kind).toBe("timeout");
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("connexion refusée : erreur réseau", async () => {
    const srv = createServer();
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as AddressInfo).port;
    await new Promise((r) => srv.close(r));
    const err = (await new SmsGatewayClient({ baseUrl: `http://127.0.0.1:${port}`, apiKey: "k" }).getGatewayStatus().catch((e: unknown) => e)) as SmsGatewayError;
    expect(err).toMatchObject({ kind: "network", code: "NETWORK_ERROR" });
  });

  it("ne suit pas les redirections (la clé ne part pas ailleurs)", async () => {
    let leaked = false;
    const target = createServer((req, res) => { leaked = !!req.headers["x-api-key"]; res.end("{}"); });
    await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
    const tport = (target.address() as AddressInfo).port;
    const redirector = createServer((_q, res) => { res.writeHead(302, { location: `http://127.0.0.1:${tport}/x` }); res.end(); });
    await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", r));
    const rport = (redirector.address() as AddressInfo).port;
    const sms = new SmsGatewayClient({ baseUrl: `http://127.0.0.1:${rport}`, apiKey: "smsgw_k", authHeader: "x-api-key" });
    const err = (await sms.getGatewayStatus().catch((e: unknown) => e)) as SmsGatewayError;
    for (const s of [target, redirector]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
    expect(err).toBeInstanceOf(SmsGatewayError);
    expect(leaked).toBe(false);
  });

  it("réponse non JSON d'un vrai serveur", async () => {
    const srv = createServer((_q, res) => { res.writeHead(502, { "content-type": "text/html" }); res.end("<h1>Bad Gateway</h1>"); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const err = (await new SmsGatewayClient({ baseUrl: url, apiKey: "k" }).getGatewayStatus().catch((e: unknown) => e)) as SmsGatewayError;
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
    expect(err).toMatchObject({ kind: "http", httpStatus: 502 });
  });
});

describe("exemples", () => {
  it("sendOtp : passerelle déconnectée => pas d'envoi", async () => {
    const m = await startMockGateway({ apiKey: "k", connected: false });
    try {
      const sms = new SmsGatewayClient({ baseUrl: m.url, apiKey: "k" });
      await expect(sendOtp(sms, "+22501020304", "123456", "1")).rejects.toThrow(/indisponible/);
      expect(m.messages.size).toBe(0);
    } finally { await m.close(); }
  });

  it("basic.ts s'exécute contre la passerelle simulée", async () => {
    const lines: unknown[][] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => { lines.push(a); };
    try { await main(); } finally { console.log = orig; }
    expect(lines.some((l) => String(l[0]).startsWith("statut final") && l[1] === "DELIVERED")).toBe(true);
  });
});
