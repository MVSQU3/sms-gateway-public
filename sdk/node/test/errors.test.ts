import { describe, expect, it } from "vitest";
import { SmsGatewayClient, SmsGatewayError, parseRetryAfter } from "sms-gateway-client";
import { fakeFetch, ID, json } from "./helpers/fake-fetch.js";

const base = { baseUrl: "https://sms.example.com", apiKey: "smsgw_secretkey" };
const send = { to: "+22501020304", message: "Code secret 987654", idempotencyKey: "otp-1" };

async function errorOf(responder: Parameters<typeof fakeFetch>[0], extra = {}): Promise<SmsGatewayError> {
  const f = fakeFetch(responder);
  const sms = new SmsGatewayClient({ ...base, fetch: f.fetch, ...extra });
  const err = await sms.sendMessage(send).then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(SmsGatewayError);
  return err as SmsGatewayError;
}

describe("erreurs HTTP", () => {
  it("400", async () => {
    const e = await errorOf(() => json(400, { error: "Numéro hors format E.164" }));
    expect(e).toMatchObject({ kind: "http", httpStatus: 400, name: "SmsGatewayError" });
    expect(e.message).toContain("Numéro hors format E.164");
    expect(e.isOutcomeUnknown).toBe(false);
  });

  it("401", async () => {
    const e = await errorOf(() => json(401, { error: "Clé API absente ou invalide" }));
    expect(e.httpStatus).toBe(401);
    expect(e.isAuthError).toBe(true);
  });

  it("404", async () => {
    const f = fakeFetch(() => json(404, { error: "Demande introuvable" }));
    const sms = new SmsGatewayClient({ ...base, fetch: f.fetch });
    const e = await sms.getMessage(ID).then(() => undefined, (x: unknown) => x as SmsGatewayError);
    expect(e?.isNotFound).toBe(true);
  });

  it("409", async () => {
    const e = await errorOf(() => json(409, { error: "Clé d'idempotence déjà utilisée pour un autre destinataire" }));
    expect(e.isIdempotencyConflict).toBe(true);
  });

  it("429 DAILY_LIMIT se distingue d'une limitation de débit", async () => {
    const daily = await errorOf(() => json(429, { error: "Limite quotidienne atteinte", code: "DAILY_LIMIT" }, { "retry-after": "3600" }));
    expect(daily).toMatchObject({ httpStatus: 429, code: "DAILY_LIMIT", retryAfterSeconds: 3600 });
    expect(daily.isDailyLimit).toBe(true);
    expect(daily.isRateLimited).toBe(false);

    const rate = await errorOf(() => json(429, { error: "Trop de requêtes" }, { "retry-after": "12" }));
    expect(rate).toMatchObject({ httpStatus: 429, retryAfterSeconds: 12 });
    expect(rate.code).toBeUndefined();
    expect(rate.isRateLimited).toBe(true);
    expect(rate.isDailyLimit).toBe(false);
  });

  it("5xx : issue inconnue", async () => {
    const e = await errorOf(() => json(500, { error: "Erreur interne" }));
    expect(e.httpStatus).toBe(500);
    expect(e.isOutcomeUnknown).toBe(true);
  });

  it("réponse sans corps JSON (proxy, HTML, vide)", async () => {
    const html = await errorOf(() => new Response("<html>Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" }));
    expect(html).toMatchObject({ httpStatus: 502, kind: "http" });
    expect(html.message).toBe("HTTP 502 : Bad Gateway");
    expect(html.message).not.toContain("<html>");
    const empty = await errorOf(() => new Response(null, { status: 503 }));
    expect(empty.httpStatus).toBe(503);
  });

  it("2xx avec JSON invalide ou vide", async () => {
    expect((await errorOf(() => new Response("pas du json", { status: 202 }))).kind).toBe("invalid_response");
    expect((await errorOf(() => new Response(null, { status: 202 }))).kind).toBe("invalid_response");
  });

  it("tronque le message serveur et ignore un code non texte", async () => {
    const e = await errorOf(() => json(400, { error: "x".repeat(5000), code: 5 }));
    expect(e.message.length).toBeLessThan(260);
    expect(e.code).toBeUndefined();
  });
});

describe("Retry-After", () => {
  it("secondes entières", () => expect(parseRetryAfter("120")).toBe(120));
  it("date HTTP", () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    expect(parseRetryAfter("Tue, 01 Dec 2026 10:00:30 GMT", now)).toBe(30);
    expect(parseRetryAfter("Tue, 01 Dec 2026 09:00:00 GMT", now)).toBe(0);
  });
  it.each([null, "", "-5", "1.5", "bientôt", "12abc"])("ignore %j", (v) => expect(parseRetryAfter(v)).toBeUndefined());

  it("absent : propriété non définie", async () => {
    const e = await errorOf(() => json(429, { error: "Trop de requêtes" }));
    expect(e.retryAfterSeconds).toBeUndefined();
  });
});

describe("réseau, délai, annulation", () => {
  it("erreur réseau", async () => {
    const e = await errorOf(() => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); });
    expect(e).toMatchObject({ kind: "network", code: "NETWORK_ERROR", httpStatus: 0 });
    expect(e.message).toContain("ECONNREFUSED");
    expect(e.isOutcomeUnknown).toBe(true);
  });

  it("délai dépassé", async () => {
    const e = await errorOf(
      (c) => new Promise<Response>((_, reject) => {
        c.init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
      { timeoutMs: 30 },
    );
    expect(e).toMatchObject({ kind: "timeout", code: "TIMEOUT", httpStatus: 0 });
    expect(e.isOutcomeUnknown).toBe(true);
  });

  it("annulation par l'appelant en cours de requête", async () => {
    const ac = new AbortController();
    const f = fakeFetch(
      (c) => new Promise<Response>((_, reject) => {
        c.init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        setTimeout(() => ac.abort(), 10);
      }),
    );
    const sms = new SmsGatewayClient({ ...base, fetch: f.fetch });
    const e = await sms.sendMessage(send, { signal: ac.signal }).then(() => undefined, (x: unknown) => x as SmsGatewayError);
    expect(e).toMatchObject({ kind: "aborted", code: "ABORTED" });
    expect(e?.isOutcomeUnknown).toBe(false);
  });
});

describe("aucune fuite d'information sensible", () => {
  it("ni clé, ni texte, ni numéro complet dans les erreurs", async () => {
    const cases: SmsGatewayError[] = [
      await errorOf(() => json(400, { error: "Requête invalide" })),
      await errorOf(() => json(500, { error: "Erreur interne" })),
      await errorOf(() => { throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }); }),
      await errorOf(() => new Response("987654 smsgw_secretkey", { status: 502 })),
      await errorOf(() => new Response("987654", { status: 202 })),
    ];
    for (const e of cases) {
      const dump = `${e.message} ${JSON.stringify({ ...e })} ${e.stack ?? ""}`;
      expect(dump).not.toContain("smsgw_secretkey");
      expect(dump).not.toContain("987654");
      expect(dump).not.toContain("22501020304");
    }
  });
});
