import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SmsGatewayClient, SmsGatewayError } from "sms-gateway-client";
import { fakeFetch, ID, json, msg } from "./helpers/fake-fetch.js";

const base = { baseUrl: "https://sms.example.com", apiKey: "smsgw_secretkey" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(responder: Parameters<typeof fakeFetch>[0]) {
  const f = fakeFetch(responder);
  return { sms: new SmsGatewayClient({ ...base, fetch: f.fetch }), calls: f.calls };
}

/** Temps simulé écoulé au moment où la promesse se termine (et non à la fin de l'avance d'horloge). */
async function elapsedAt<T>(p: Promise<T>, ms: number): Promise<{ at: number; value: T | unknown }> {
  const t0 = Date.now();
  let at = -1;
  const done = p.then((v) => v, (e: unknown) => e).then((v) => { at = Date.now() - t0; return v; });
  await vi.advanceTimersByTimeAsync(ms);
  return { at, value: await done };
}

/** Lance le suivi et fait avancer l'horloge simulée jusqu'à son terme. */
async function run<T>(p: Promise<T>, ms: number): Promise<T> {
  const settled = p.then((v) => ({ v }), (e: unknown) => ({ e }));
  await vi.advanceTimersByTimeAsync(ms);
  const r = await settled;
  if ("e" in r) throw r.e;
  return r.v;
}

const script = (...statuses: string[]) => (_c: unknown, n: number) =>
  json(200, msg(statuses[Math.min(n, statuses.length - 1)]!));

describe("waitForMessage", () => {
  it("s'arrête à DELIVERED, preuve de réception", async () => {
    const { sms, calls } = setup(script("PENDING", "PROCESSING", "SENT", "DELIVERED"));
    const seen: string[] = [];
    const r = await run(sms.waitForMessage(ID, { intervalMs: 1000, onPoll: (m) => seen.push(m.status) }), 60_000);
    expect(r).toMatchObject({ settled: true, timedOut: false, delivered: true });
    expect(seen).toEqual(["PENDING", "PROCESSING", "SENT", "DELIVERED"]);
    expect(calls).toHaveLength(4);
  });

  it("s'arrête à FAILED, sans delivered", async () => {
    const { sms } = setup(script("PROCESSING", "FAILED"));
    const r = await run(sms.waitForMessage(ID, { intervalMs: 1000 }), 60_000);
    expect(r).toMatchObject({ settled: true, delivered: false });
    expect(r.message.status).toBe("FAILED");
  });

  it("SENT n'est pas définitif : délai écoulé, timedOut, delivered false", async () => {
    const { sms } = setup(script("SENT"));
    const r = await run(sms.waitForMessage(ID, { intervalMs: 1000, timeoutMs: 5000 }), 10_000);
    expect(r).toMatchObject({ settled: false, timedOut: true, delivered: false });
    expect(r.message.status).toBe("SENT");
  });

  it("UNKNOWN reste non définitif, un résultat tardif le remplace", async () => {
    const { sms } = setup(script("UNKNOWN", "UNKNOWN", "DELIVERED"));
    const r = await run(sms.waitForMessage(ID, { intervalMs: 1000 }), 60_000);
    expect(r.message.status).toBe("DELIVERED");
    expect(r.delivered).toBe(true);
  });

  it("UNKNOWN jusqu'au délai : timedOut sans preuve", async () => {
    const { sms } = setup(script("UNKNOWN"));
    const r = await run(sms.waitForMessage(ID, { intervalMs: 1000, timeoutMs: 3000 }), 10_000);
    expect(r).toMatchObject({ timedOut: true, delivered: false });
    expect(r.message.status).toBe("UNKNOWN");
  });

  it("`until` permet de s'arrêter plus tôt sur SENT, sans le prendre pour une livraison", async () => {
    const { sms } = setup(script("PENDING", "SENT"));
    const r = await run(sms.waitForMessage(ID, { intervalMs: 1000, until: ["SENT", "DELIVERED", "FAILED"] }), 60_000);
    expect(r).toMatchObject({ settled: true, delivered: false });
  });

  it("ne fait que des GET : jamais d'envoi", async () => {
    const { sms, calls } = setup(script("UNKNOWN", "FAILED"));
    await run(sms.waitForMessage(ID, { intervalMs: 1000 }), 60_000);
    expect(calls.every((c) => c.init.method === "GET" && c.url.endsWith(`/api/v1/messages/${ID}`))).toBe(true);
  });

  it("allonge l'intervalle jusqu'au plafond", async () => {
    const times: number[] = [];
    const { sms } = setup(() => { times.push(Date.now()); return json(200, msg("SENT")); });
    const t0 = Date.now();
    await run(sms.waitForMessage(ID, { intervalMs: 1000, backoffFactor: 2, maxIntervalMs: 4000, timeoutMs: 20_000 }), 30_000);
    expect(times.slice(0, 5).map((t) => t - t0)).toEqual([0, 1000, 3000, 7000, 11_000]);
  });

  it("absorbe les erreurs transitoires (réseau, 5xx)", async () => {
    const { sms, calls } = setup((_c, n) => {
      if (n === 0) throw new TypeError("fetch failed");
      if (n === 1) return json(503, { error: "x" });
      return json(200, msg("DELIVERED"));
    });
    const r = await run(sms.waitForMessage(ID, { intervalMs: 1000 }), 60_000);
    expect(r.delivered).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it("respecte Retry-After sur 429", async () => {
    const times: number[] = [];
    const { sms } = setup((_c, n) => {
      times.push(Date.now());
      return n === 0 ? json(429, { error: "Trop de requêtes" }, { "retry-after": "7" }) : json(200, msg("DELIVERED"));
    });
    const t0 = Date.now();
    await run(sms.waitForMessage(ID, { intervalMs: 1000 }), 60_000);
    expect(times[1]! - t0).toBe(7000);
  });

  it.each([[401], [404], [400]])("lève immédiatement sur %i", async (status) => {
    const { sms, calls } = setup(() => json(status, { error: "x" }));
    await expect(run(sms.waitForMessage(ID, { intervalMs: 1000 }), 60_000)).rejects.toMatchObject({ httpStatus: status });
    expect(calls).toHaveLength(1);
  });

  it("aucune lecture réussie avant l'échéance : timeout dont la cause est la dernière erreur", async () => {
    const { sms } = setup(() => json(503, { error: "x" }));
    const err = await run(sms.waitForMessage(ID, { intervalMs: 1000, timeoutMs: 3000 }), 10_000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SmsGatewayError);
    expect(err).toMatchObject({ kind: "timeout", code: "TIMEOUT" });
    expect(((err as SmsGatewayError).cause as SmsGatewayError).httpStatus).toBe(503);
  });

  it("peut être annulé", async () => {
    const ac = new AbortController();
    const { sms } = setup(script("SENT"));
    const p = sms.waitForMessage(ID, { intervalMs: 1000, signal: ac.signal });
    const settled = p.then(() => undefined, (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1500);
    ac.abort();
    await vi.advanceTimersByTimeAsync(10);
    expect(await settled).toMatchObject({ kind: "aborted" });
  });

  it("valide ses paramètres", async () => {
    const { sms, calls } = setup(script("SENT"));
    for (const o of [{ intervalMs: 10 }, { intervalMs: 5000, maxIntervalMs: 1000 }, { backoffFactor: 0.5 }, { timeoutMs: 0 }, { timeoutMs: -1 }, { until: ["X" as never] }]) {
      await expect(sms.waitForMessage(ID, o)).rejects.toMatchObject({ kind: "validation" });
    }
    await expect(sms.waitForMessage("pas-un-uuid")).rejects.toMatchObject({ kind: "validation" });
    expect(calls).toHaveLength(0);
  });

  describe("échéance globale", () => {
    /** fetch qui ne répond jamais mais respecte l'annulation. */
    const hang = (c: { init: { signal?: AbortSignal | null } }) =>
      new Promise<Response>((_, reject) => {
        c.init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });

    it("timeoutMs global inférieur au timeout HTTP du client : la requête en cours est annulée à l'échéance", async () => {
      const f = fakeFetch((c, n) => (n === 0 ? json(200, msg("SENT")) : hang(c)));
      const sms = new SmsGatewayClient({ ...base, fetch: f.fetch, timeoutMs: 60_000 });
      const { at, value } = await elapsedAt(sms.waitForMessage(ID, { intervalMs: 1000, timeoutMs: 5000 }), 20_000);
      const r = value as { timedOut: boolean; delivered: boolean; message: { status: string } };
      expect(r).toMatchObject({ timedOut: true, delivered: false });
      expect(r.message.status).toBe("SENT"); // dernier état connu conservé
      expect(f.calls[1]!.init.signal!.aborted).toBe(true);
      expect(at).toBe(5000); // rendu à l'échéance, pas au timeout HTTP de 60 s
    });

    it("requête qui ne répond jamais dès la première lecture : TIMEOUT, pas de blocage", async () => {
      const f = fakeFetch(hang);
      const sms = new SmsGatewayClient({ ...base, fetch: f.fetch, timeoutMs: 60_000 });
      const err = await run(sms.waitForMessage(ID, { timeoutMs: 3000 }), 10_000).catch((e: unknown) => e);
      expect(err).toMatchObject({ kind: "timeout", code: "TIMEOUT" });
      expect(f.calls).toHaveLength(1);
    });

    it("le temps des requêtes compte dans l'échéance", async () => {
      // Chaque lecture dure 2 s ; avec 5 s d'échéance et 1 s de pause, on ne peut pas en faire 5.
      const f = fakeFetch(
        () => new Promise<Response>((resolve) => setTimeout(() => resolve(json(200, msg("SENT"))), 2000)),
      );
      const sms = new SmsGatewayClient({ ...base, fetch: f.fetch });
      const { at, value } = await elapsedAt(
        sms.waitForMessage(ID, { intervalMs: 1000, maxIntervalMs: 1000, timeoutMs: 5000 }),
        30_000,
      );
      expect((value as { timedOut: boolean }).timedOut).toBe(true);
      expect(at).toBe(5000);
      expect(f.calls).toHaveLength(2); // lectures à 0 s (→ 2 s) et à 3 s (coupée à 5 s)
    });

    it("réponse reçue après l'échéance (fetch ignorant l'annulation) : ignorée", async () => {
      const f = fakeFetch(
        (_c, n) =>
          n === 0
            ? json(200, msg("SENT"))
            : new Promise<Response>((resolve) => setTimeout(() => resolve(json(200, msg("DELIVERED"))), 8000)),
      );
      const sms = new SmsGatewayClient({ ...base, fetch: f.fetch });
      const seen: string[] = [];
      const r = await run(sms.waitForMessage(ID, { intervalMs: 1000, timeoutMs: 5000, onPoll: (m) => seen.push(m.status) }), 30_000);
      expect(r).toMatchObject({ timedOut: true, delivered: false });
      expect(r.message.status).toBe("SENT");
      expect(seen).toEqual(["SENT"]);
    });

    it("aucune requête supplémentaire après l'expiration", async () => {
      const { sms, calls } = setup(script("SENT"));
      await run(sms.waitForMessage(ID, { intervalMs: 1000, maxIntervalMs: 1000, timeoutMs: 3500 }), 5000);
      const n = calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls.length).toBe(n);
      expect(n).toBeLessThanOrEqual(4); // lectures à 0, 1, 2, 3 s
    });

    it("pas de lecture lancée pile à l'échéance", async () => {
      const { sms, calls } = setup(script("SENT"));
      await run(sms.waitForMessage(ID, { intervalMs: 1000, maxIntervalMs: 1000, timeoutMs: 3000 }), 5000);
      expect(calls).toHaveLength(3); // 0, 1, 2 s ; pas à 3 s
    });

    it("annulation manuelle pendant une requête : kind aborted, la requête est annulée", async () => {
      const ac = new AbortController();
      const f = fakeFetch(hang);
      const sms = new SmsGatewayClient({ ...base, fetch: f.fetch, timeoutMs: 60_000 });
      const settled = sms.waitForMessage(ID, { signal: ac.signal }).then(() => undefined, (e: unknown) => e);
      await vi.advanceTimersByTimeAsync(500);
      ac.abort();
      await vi.advanceTimersByTimeAsync(10);
      expect(await settled).toMatchObject({ kind: "aborted", code: "ABORTED" });
      expect(f.calls[0]!.init.signal!.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.calls).toHaveLength(1);
    });

    it("signal déjà annulé : aucune requête", async () => {
      const ac = new AbortController();
      ac.abort();
      const { sms, calls } = setup(script("SENT"));
      await expect(sms.waitForMessage(ID, { signal: ac.signal })).rejects.toMatchObject({ kind: "aborted" });
      expect(calls).toHaveLength(0);
    });
  });
});
