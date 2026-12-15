import { describe, expect, it } from "vitest";
import { SmsGatewayClient, SmsGatewayError } from "sms-gateway-client";
import { fakeFetch, ID, json, msg } from "./helpers/fake-fetch.js";

const base = { baseUrl: "https://sms.example.com", apiKey: "smsgw_secretkey" };
const send = { to: "+22501020304", message: "Votre code est 123456", idempotencyKey: "otp-1" };

function client(responder: Parameters<typeof fakeFetch>[0], extra = {}) {
  const f = fakeFetch(responder);
  return { sms: new SmsGatewayClient({ ...base, fetch: f.fetch, ...extra }), calls: f.calls };
}

async function fails(p: Promise<unknown>): Promise<SmsGatewayError> {
  const err = await p.then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(SmsGatewayError);
  return err as SmsGatewayError;
}

describe("configuration", () => {
  it.each([
    [{ ...base, baseUrl: "" }],
    [{ ...base, baseUrl: "ftp://x" }],
    [{ ...base, baseUrl: "pas une url" }],
    [{ ...base, baseUrl: "https://user:pw@x.com" }],
    [{ ...base, baseUrl: "https://x.com/?a=1" }],
    [{ ...base, apiKey: "" }],
    [{ ...base, apiKey: "a b" }],
    [{ ...base, apiKey: "clé\r\nX: 1" }],
    [{ ...base, timeoutMs: 0 }],
    [{ ...base, maxRetries: 6 }],
    [{ ...base, authHeader: "cookie" as never }],
  ])("refuse %j", (cfg) => {
    const err = (() => { try { new SmsGatewayClient(cfg); } catch (e) { return e; } })();
    expect(err).toBeInstanceOf(SmsGatewayError);
    expect((err as SmsGatewayError).kind).toBe("validation");
    expect(String((err as Error).message)).not.toContain("smsgw_");
  });

  it("ne révèle pas la clé via JSON ni console", () => {
    const sms = new SmsGatewayClient(base);
    expect(JSON.stringify(sms)).not.toContain("secretkey");
    expect(Object.keys(sms)).toEqual([]);
  });
});

describe("URL et en-têtes", () => {
  it("construit les URL, avec préfixe de chemin et slash final", async () => {
    const { sms, calls } = client(() => json(200, msg("SENT")), { baseUrl: "https://gw.example.com/sms/" });
    await sms.getMessage(ID);
    expect(calls[0]!.url).toBe(`https://gw.example.com/sms/api/v1/messages/${ID}`);
  });

  it("authentifie par Bearer par défaut", async () => {
    const { sms, calls } = client(() => json(200, msg("SENT")));
    await sms.getMessage(ID);
    const h = calls[0]!.init.headers;
    expect(h.authorization).toBe("Bearer smsgw_secretkey");
    expect(h["x-api-key"]).toBeUndefined();
    expect(h.accept).toBe("application/json");
    expect(calls[0]!.init.redirect).toBe("error");
  });

  it("authentifie par X-API-Key sur demande", async () => {
    const { sms, calls } = client(() => json(200, msg("SENT")), { authHeader: "x-api-key" });
    await sms.getMessage(ID);
    expect(calls[0]!.init.headers["x-api-key"]).toBe("smsgw_secretkey");
    expect(calls[0]!.init.headers.authorization).toBeUndefined();
  });
});

describe("sendMessage", () => {
  it("poste to/message, avec Idempotency-Key en en-tête seulement", async () => {
    const { sms, calls } = client(() => json(202, { messageId: ID, status: "PENDING" }));
    expect(await sms.sendMessage(send)).toEqual({ messageId: ID, status: "PENDING" });
    const c = calls[0]!;
    expect(c.url).toBe("https://sms.example.com/api/v1/messages");
    expect(c.init.method).toBe("POST");
    expect(c.init.headers["idempotency-key"]).toBe("otp-1");
    expect(c.init.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(c.init.body as string)).toEqual({ to: send.to, message: send.message });
  });

  it("valide localement sans aucune requête", async () => {
    const { sms, calls } = client(() => json(202, { messageId: ID, status: "PENDING" }));
    const bad = [
      { ...send, to: "0612345678" }, { ...send, to: "+0123456789" }, { ...send, to: "+1234567" },
      { ...send, to: "+1234567890123456" }, { ...send, to: " +22501020304" }, { ...send, to: "+22501020304\n" },
      { ...send, to: "+225 01 02 03 04" }, { ...send, to: 22501020304 as never },
      { ...send, message: "" }, { ...send, message: "  \n" }, { ...send, message: "a".repeat(1601) },
      { ...send, message: 5 as never },
      { ...send, idempotencyKey: "" }, { ...send, idempotencyKey: "k".repeat(256) },
      { ...send, idempotencyKey: " k" }, { ...send, idempotencyKey: "clé" }, { ...send, idempotencyKey: undefined as never },
    ];
    for (const input of bad) {
      const err = await fails(sms.sendMessage(input));
      expect(err.kind).toBe("validation");
      expect(err.code).toBe("VALIDATION_ERROR");
      expect(err.httpStatus).toBe(0);
      expect(err.message).not.toContain("123456");
    }
    expect(calls).toHaveLength(0);
  });

  it("accepte les bornes : 8 et 15 chiffres, 1600 unités UTF-16, clé de 255", async () => {
    const { sms, calls } = client(() => json(202, { messageId: ID, status: "PENDING" }));
    await sms.sendMessage({ to: "+12345678", message: "a", idempotencyKey: "k" });
    await sms.sendMessage({ to: "+123456789012345", message: "a".repeat(1600), idempotencyKey: "k".repeat(255) });
    expect(calls).toHaveLength(2);
  });

  it("compte les émojis comme 2 unités UTF-16", async () => {
    const { sms } = client(() => json(202, { messageId: ID, status: "PENDING" }));
    await sms.sendMessage({ ...send, message: "😀".repeat(800) });
    expect((await fails(sms.sendMessage({ ...send, message: "😀".repeat(801) }))).kind).toBe("validation");
  });

  it("n'envoie jamais de nouvelle tentative par défaut", async () => {
    const { sms, calls } = client(() => json(503, { error: "indisponible" }));
    const err = await fails(sms.sendMessage(send));
    expect(err.httpStatus).toBe(503);
    expect(calls).toHaveLength(1);
  });

  it("rejette une réponse 2xx inattendue", async () => {
    const { sms } = client(() => json(202, { messageId: ID, status: "SENT" }));
    const err = await fails(sms.sendMessage(send));
    expect(err.kind).toBe("invalid_response");
    expect(err.isOutcomeUnknown).toBe(true);
  });
});

describe("retry optionnel : même clé, jamais de nouvelle", () => {
  it("rejoue après erreur réseau avec la même clé", async () => {
    const { sms, calls } = client((_c, n) => {
      if (n < 2) throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      return json(202, { messageId: ID, status: "PENDING" });
    }, { maxRetries: 3, retryDelayMs: 1 });
    expect((await sms.sendMessage(send)).messageId).toBe(ID);
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.init.headers["idempotency-key"]))).toEqual(new Set(["otp-1"]));
  });

  it("rejoue sur 5xx, s'arrête à maxRetries", async () => {
    const { sms, calls } = client(() => json(500, { error: "Erreur interne" }), { maxRetries: 2, retryDelayMs: 1 });
    expect((await fails(sms.sendMessage(send))).httpStatus).toBe(500);
    expect(calls).toHaveLength(3);
  });

  it.each([400, 401, 404, 409, 429])("ne rejoue pas sur %i", async (status) => {
    const { sms, calls } = client(() => json(status, { error: "x" }), { maxRetries: 3, retryDelayMs: 1 });
    await fails(sms.sendMessage(send));
    expect(calls).toHaveLength(1);
  });

  it("ne rejoue pas sur annulation", async () => {
    const ac = new AbortController();
    ac.abort();
    const { sms, calls } = client(() => json(202, {}), { maxRetries: 3 });
    expect((await fails(sms.sendMessage(send, { signal: ac.signal }))).kind).toBe("aborted");
    expect(calls).toHaveLength(0);
  });
});

describe("getMessage et statuts", () => {
  it.each(["PENDING", "PROCESSING", "SENT", "DELIVERED", "FAILED", "UNKNOWN"])("lit le statut %s", async (s) => {
    const { sms } = client(() => json(200, msg(s, s === "FAILED" ? { failureReason: "NO_SERVICE" } : {})));
    const m = await sms.getMessage(ID);
    expect(m.status).toBe(s);
  });

  it("refuse un identifiant qui n'est pas un UUID, sans requête (pas d'injection de chemin)", async () => {
    const { sms, calls } = client(() => json(200, msg("SENT")));
    for (const id of ["", "../gateway/status", `${ID}/x`, `${ID}?a=1`, "1"]) {
      expect((await fails(sms.getMessage(id))).kind).toBe("validation");
    }
    expect(calls).toHaveLength(0);
  });

  it("rejette un statut inconnu de la réponse", async () => {
    const { sms } = client(() => json(200, msg("WHATEVER")));
    expect((await fails(sms.getMessage(ID))).kind).toBe("invalid_response");
  });
});

describe("listMessages", () => {
  it("envoie les filtres", async () => {
    const { sms, calls } = client(() => json(200, { items: [msg("FAILED")], limit: 5, offset: 10 }));
    const page = await sms.listMessages({
      limit: 5, offset: 10, status: "FAILED",
      from: new Date("2026-12-01T00:00:00Z"), to: "2026-12-02",
    });
    expect(page.items).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/api/v1/messages");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      limit: "5", offset: "10", status: "FAILED", from: "2026-12-01T00:00:00.000Z", to: "2026-12-02",
    });
  });

  it.each([
    [new Date("2026-12-01T00:00:00Z"), new Date("2026-12-02T00:00:00Z")],
    ["2026-12-01", "2026-12-02"],
    [new Date("2026-12-01T00:00:00Z"), "2026-12-02"],
    ["2026-12-01", new Date("2026-12-02T00:00:00Z")],
    ["2026-12-01T10:00:00+02:00", "2026-12-01T09:00:00Z"],
  ])("accepte une période valide (%s, %s)", async (from, to) => {
    const { sms, calls } = client(() => json(200, { items: [], limit: 20, offset: 0 }));
    await sms.listMessages({ from, to });
    expect(calls).toHaveLength(1);
  });

  it("sans filtre : aucune chaîne de requête", async () => {
    const { sms, calls } = client(() => json(200, { items: [], limit: 20, offset: 0 }));
    await sms.listMessages();
    expect(calls[0]!.url).toBe("https://sms.example.com/api/v1/messages");
  });

  it("valide les filtres localement", async () => {
    const { sms, calls } = client(() => json(200, { items: [], limit: 20, offset: 0 }));
    const bad = [
      { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { offset: -1 }, { status: "DONE" as never },
      { from: "hier" }, { from: new Date("x") },
      { from: new Date("2026-12-02"), to: new Date("2026-12-01") },
      { from: new Date("2026-12-01"), to: new Date("2026-12-01") },
      { from: "2026-12-02", to: "2026-12-01" },
      { from: "2026-12-01", to: "2026-12-01" },
      { from: new Date("2026-12-02T00:00:00Z"), to: "2026-12-01" },
      { from: "2026-12-02", to: new Date("2026-12-01T00:00:00Z") },
      { from: "2026-12-01T10:00:00+02:00", to: "2026-12-01T07:00:00Z" }, // 08:00Z >= 07:00Z
      { from: "2026-12-01T10:00", to: new Date("2026-12-01T09:00:00Z") }, // sans fuseau : UTC
    ];
    for (const o of bad) expect((await fails(sms.listMessages(o))).kind).toBe("validation");
    expect(calls).toHaveLength(0);
  });
});

describe("getGatewayStatus", () => {
  it("renvoie connexion et quota", async () => {
    const body = { connected: true, lastHeartbeat: "2026-12-01T10:00:00.000Z", dailySent: 3, dailyLimit: 200 };
    const { sms, calls } = client(() => json(200, body));
    expect(await sms.getGatewayStatus()).toEqual(body);
    expect(calls[0]!.url).toBe("https://sms.example.com/api/v1/gateway/status");
  });

  it("accepte lastHeartbeat null, rejette une forme inattendue", async () => {
    const ok = client(() => json(200, { connected: false, lastHeartbeat: null, dailySent: 0, dailyLimit: 1 }));
    expect((await ok.sms.getGatewayStatus()).lastHeartbeat).toBeNull();
    const ko = client(() => json(200, { connected: "oui" }));
    expect((await fails(ko.sms.getGatewayStatus())).kind).toBe("invalid_response");
  });
});
