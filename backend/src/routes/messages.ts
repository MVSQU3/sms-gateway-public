import type { FastifyError, FastifyInstance } from "fastify";
import type pg from "pg";
import { validateMessage, validatePhoneNumber } from "../domain/phone.js";
import { MESSAGE_STATUSES } from "../domain/status.js";
import { createMessage, type DailyQuota, findMessage, listMessages } from "../repo/messages.js";

const MAX_KEY_LENGTH = 255;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const STATUSES: readonly string[] = MESSAGE_STATUSES;

/** undefined -> défaut ; entier décimal strict -> nombre ; sinon null (invalide). */
function parseIntParam(v: unknown, fallback: number): number | null {
  if (v === undefined) return fallback;
  if (typeof v !== "string" || !/^\d{1,9}$/.test(v)) return null;
  return Number(v);
}

/** undefined -> undefined ; date ISO 8601 valide -> Date ; sinon null (invalide). */
function parseDateParam(v: unknown): Date | undefined | null {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(v)) {
    return null;
  }
  // Sans fuseau explicite, l'heure est lue en UTC et non en heure locale du serveur.
  const naive = v.length > 10 && !/(Z|[+-]\d{2}:?\d{2})$/.test(v);
  const d = new Date(naive ? `${v.replace(" ", "T")}Z` : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Les messages d'erreur ne reprennent jamais le texte reçu (ADR 0007).
function badRequest(reply: { code(n: number): { send(b: unknown): unknown } }, error: string) {
  return reply.code(400).send({ error });
}

/** "+33612345678" -> "+33******78" : indicatif et deux derniers chiffres (ADR 0007). */
export function maskNumber(e164: string): string {
  return `${e164.slice(0, 3)}${"*".repeat(Math.max(e164.length - 5, 0))}${e164.slice(-2)}`;
}

export function registerMessageRoutes(
  app: FastifyInstance,
  pool: pg.Pool,
  onMessageCreated: () => void,
  quota: DailyQuota,
): void {
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = typeof err.statusCode === "number" && err.statusCode < 500 ? err.statusCode : 500;
    // Seul le code est journalisé : le message d'une erreur de parsing peut citer le corps.
    if (status >= 500) req.log.error({ code: err.code, name: err.name }, "erreur interne");
    else req.log.warn({ code: err.code, status }, "requête rejetée");
    if (status >= 500) return reply.code(500).send({ error: "Erreur interne" });
    return reply.code(status).send({ error: "Requête invalide" });
  });

  app.post("/api/v1/messages", async (req, reply) => {
    const rawKey = req.headers["idempotency-key"];
    if (typeof rawKey !== "string" || rawKey.length < 1 || rawKey.length > MAX_KEY_LENGTH) {
      return badRequest(reply, "En-tête Idempotency-Key requis (1 à 255 caractères)");
    }
    const body: unknown = req.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return badRequest(reply, "Corps JSON attendu");
    }
    const { to, message } = body as Record<string, unknown>;
    if (typeof to !== "string" || typeof message !== "string") {
      return badRequest(reply, "Les champs « to » et « message » doivent être des chaînes");
    }
    const phone = validatePhoneNumber(to);
    if (!phone.valid) return badRequest(reply, phone.reason);
    const text = validateMessage(message);
    if (!text.valid) return badRequest(reply, text.reason);

    const apiKeyId = req.apiKeyId;
    const result = await createMessage(pool, {
      apiKeyId,
      idempotencyKey: rawKey,
      to: phone.e164,
      text: text.text,
    }, quota);
    if (result.kind === "limit") {
      req.log.warn({ limit: quota.limit }, "limite quotidienne atteinte");
      return reply
        .code(429)
        .header("retry-after", String(result.retryAfterS))
        .send({ error: "Limite quotidienne atteinte", code: "DAILY_LIMIT" });
    }
    if (result.kind === "conflict") {
      return reply.code(409).send({ error: "Clé d'idempotence déjà utilisée pour un autre destinataire" });
    }
    req.log.info(
      { messageId: result.messageId, to: maskNumber(phone.e164), replayed: result.kind === "replayed" },
      "demande enregistrée",
    );
    // La transmission à l'agent ne retarde pas la réponse HTTP.
    if (result.kind === "created") onMessageCreated();
    return reply.code(202).send({ messageId: result.messageId, status: "PENDING" });
  });

  app.get("/api/v1/messages", async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const limit = parseIntParam(q.limit, DEFAULT_LIMIT);
    if (limit === null || limit < 1 || limit > MAX_LIMIT) {
      return badRequest(reply, "Paramètre « limit » invalide (entier strictement positif, borné)");
    }
    const offset = parseIntParam(q.offset, 0);
    if (offset === null || offset < 0) {
      return badRequest(reply, "Paramètre « offset » invalide (entier positif ou nul)");
    }
    let status: string | undefined;
    if (q.status !== undefined) {
      if (typeof q.status !== "string" || !STATUSES.includes(q.status)) {
        return badRequest(reply, `Paramètre « status » invalide (${STATUSES.join(", ")})`);
      }
      status = q.status;
    }
    const from = parseDateParam(q.from);
    const to = parseDateParam(q.to);
    if (from === null) return badRequest(reply, "Paramètre « from » invalide (date ISO 8601)");
    if (to === null) return badRequest(reply, "Paramètre « to » invalide (date ISO 8601)");
    if (from && to && from.getTime() >= to.getTime()) {
      return badRequest(reply, "Période invalide : « from » doit précéder « to »");
    }

    const apiKeyId = req.apiKeyId;
    const items = await listMessages(pool, apiKeyId, { limit, offset, status, from, to });
    req.log.info(
      { count: items.length, limit, offset, status, from: from?.toISOString(), to: to?.toISOString() },
      "historique consulté",
    );
    return reply.code(200).send({ items, limit, offset });
  });

  app.get("/api/v1/messages/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return badRequest(reply, "Identifiant invalide");
    const apiKeyId = req.apiKeyId;
    const message = await findMessage(pool, apiKeyId, id);
    if (!message) return reply.code(404).send({ error: "Demande introuvable" });
    req.log.info({ messageId: message.messageId, to: maskNumber(message.to) }, "demande consultée");
    return reply.code(200).send(message);
  });
}
