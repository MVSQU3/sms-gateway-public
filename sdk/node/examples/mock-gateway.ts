// Passerelle simulée en mémoire, fidèle au contrat de docs/openapi.json. Sert aux tests et aux exemples :
// aucun SMS n'est envoyé. Les messages avancent PENDING -> PROCESSING -> SENT -> DELIVERED à chaque lecture.
import { createServer, type IncomingMessage, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

export interface MockMessage {
  messageId: string;
  to: string;
  status: string;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
}

export interface MockOptions {
  apiKey?: string;
  dailyLimit?: number;
  /** Statuts renvoyés aux lectures successives d'un message ; le dernier est conservé. */
  script?: string[];
  connected?: boolean;
}

export interface MockGateway {
  url: string;
  /** Requêtes reçues : jamais le texte des messages. */
  requests: { method: string; path: string; headers: IncomingMessage["headers"] }[];
  messages: Map<string, MockMessage>;
  close(): Promise<void>;
}

export async function startMockGateway(opts: MockOptions = {}): Promise<MockGateway> {
  const apiKey = opts.apiKey ?? "smsgw_test";
  const dailyLimit = opts.dailyLimit ?? 200;
  const script = opts.script ?? ["PENDING", "PROCESSING", "SENT", "DELIVERED"];
  const messages = new Map<string, MockMessage>();
  const byKey = new Map<string, string>();
  const reads = new Map<string, number>();
  const requests: MockGateway["requests"] = [];

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      requests.push({ method: req.method ?? "", path: url.pathname + url.search, headers: req.headers });
      const send = (code: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(code, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === "/health") return send(200, { status: "ok" });
      const bearer = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? "")?.[1];
      if ((bearer ?? req.headers["x-api-key"]) !== apiKey) {
        return send(401, { error: "Clé API absente ou invalide" }, { "www-authenticate": "Bearer" });
      }
      if (req.method === "POST" && url.pathname === "/api/v1/messages") {
        const key = req.headers["idempotency-key"];
        if (typeof key !== "string" || key.length < 1 || key.length > 255) {
          return send(400, { error: "En-tête Idempotency-Key requis (1 à 255 caractères)" });
        }
        let body: { to?: unknown; message?: unknown };
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          return send(400, { error: "Requête invalide" });
        }
        if (typeof body.to !== "string" || !/^\+[1-9][0-9]{7,14}$/.test(body.to)) {
          return send(400, { error: "Numéro hors format E.164" });
        }
        if (typeof body.message !== "string" || body.message.trim() === "" || body.message.length > 1600) {
          return send(400, { error: "Message invalide" });
        }
        const existingId = byKey.get(key);
        if (existingId) {
          if (messages.get(existingId)!.to !== body.to) {
            return send(409, { error: "Clé d'idempotence déjà utilisée pour un autre destinataire" });
          }
          return send(202, { messageId: existingId, status: "PENDING" });
        }
        if (messages.size >= dailyLimit) {
          return send(429, { error: "Limite quotidienne atteinte", code: "DAILY_LIMIT" }, { "retry-after": "3600" });
        }
        const now = new Date().toISOString();
        const messageId = randomUUID();
        // Le texte n'est volontairement pas conservé (comme la passerelle réelle, ADR 0007).
        messages.set(messageId, {
          messageId, to: body.to, status: "PENDING", failureReason: null,
          createdAt: now, updatedAt: now, sentAt: null, deliveredAt: null,
        });
        byKey.set(key, messageId);
        return send(202, { messageId, status: "PENDING" });
      }
      const one = /^\/api\/v1\/messages\/([^/]+)$/.exec(url.pathname);
      if (req.method === "GET" && one) {
        const m = messages.get(one[1]!);
        if (!m) return send(404, { error: "Demande introuvable" });
        const n = reads.get(m.messageId) ?? 0;
        reads.set(m.messageId, n + 1);
        m.status = script[Math.min(n, script.length - 1)]!;
        if (m.status === "FAILED") m.failureReason = "NO_SERVICE";
        return send(200, m);
      }
      if (req.method === "GET" && url.pathname === "/api/v1/messages") {
        const status = url.searchParams.get("status");
        const items = [...messages.values()].reverse().filter((m) => !status || m.status === status);
        const limit = Number(url.searchParams.get("limit") ?? 20);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return send(200, { items: items.slice(offset, offset + limit), limit, offset });
      }
      if (req.method === "GET" && url.pathname === "/api/v1/gateway/status") {
        return send(200, {
          connected: opts.connected ?? true,
          lastHeartbeat: new Date().toISOString(),
          dailySent: messages.size,
          dailyLimit,
        });
      }
      return send(401, { error: "Clé API absente ou invalide" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    messages,
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }),
  };
}
