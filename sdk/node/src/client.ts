import { SmsGatewayError } from "./errors.js";
import {
  assertIdempotencyKey,
  assertMessageId,
  assertMessageText,
  assertPhoneNumber,
  assertStatus,
  listQuery,
} from "./validation.js";
import {
  MESSAGE_STATUSES,
  type GatewayStatus,
  type ListMessagesOptions,
  type Message,
  type MessagePage,
  type MessageStatus,
  type RequestOptions,
  type SendMessageInput,
  type SendMessageResult,
  type SmsGatewayConfig,
  type WaitForMessageOptions,
  type WaitForMessageResult,
} from "./types.js";

export const SDK_VERSION = "0.1.0";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 5;
const MAX_ERROR_TEXT = 200;
const MIN_POLL_INTERVAL_MS = 100;

interface RequestSpec {
  method: "GET" | "POST";
  path: string;
  query?: URLSearchParams;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal | undefined;
}

function configError(message: string): never {
  throw new SmsGatewayError(message, { kind: "validation", code: "VALIDATION_ERROR" });
}

function parseBaseUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") configError("baseUrl requise");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return configError("baseUrl invalide (URL absolue http ou https attendue)");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") configError("baseUrl : protocole http ou https requis");
  if (url.username || url.password) configError("baseUrl ne doit pas contenir d'identifiants");
  if (url.search || url.hash) configError("baseUrl ne doit contenir ni paramètres de requête ni fragment");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** `Retry-After` : secondes entières ou date HTTP. Renvoie des secondes entières ≥ 0, sinon undefined. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
  if (value === null) return undefined;
  const v = value.trim();
  if (/^\d{1,9}$/.test(v)) return Number(v);
  const at = Date.parse(v);
  if (Number.isNaN(at) || !/[a-z]/i.test(v)) return undefined;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNullableString(v: unknown): v is string | null {
  return v === null || typeof v === "string";
}

function isMessage(v: unknown): v is Message {
  return (
    isRecord(v) &&
    typeof v.messageId === "string" &&
    typeof v.to === "string" &&
    typeof v.status === "string" &&
    (MESSAGE_STATUSES as readonly string[]).includes(v.status) &&
    isNullableString(v.failureReason) &&
    typeof v.createdAt === "string" &&
    typeof v.updatedAt === "string" &&
    isNullableString(v.sentAt) &&
    isNullableString(v.deliveredAt)
  );
}

function invalidResponse(what: string, httpStatus: number): SmsGatewayError {
  return new SmsGatewayError(`Réponse inattendue de la passerelle (${what})`, {
    kind: "invalid_response",
    httpStatus,
    code: "INVALID_RESPONSE",
  });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(abortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function abortedError(): SmsGatewayError {
  return new SmsGatewayError("Requête annulée", { kind: "aborted", code: "ABORTED" });
}

/**
 * Client de la passerelle SMS. Réservé aux backends : la clé API ne doit jamais atteindre un navigateur
 * ni une application mobile. Le client ne journalise rien et ne conserve la clé qu'en mémoire.
 */
export class SmsGatewayClient {
  readonly #baseUrl: string;
  readonly #authName: string;
  readonly #authValue: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #maxRetries: number;
  readonly #retryDelayMs: number;

  constructor(config: SmsGatewayConfig) {
    if (!isRecord(config)) configError("Configuration requise");
    this.#baseUrl = parseBaseUrl(config.baseUrl);
    const { apiKey } = config;
    if (typeof apiKey !== "string" || !/^[\x21-\x7e]+$/.test(apiKey)) {
      configError("apiKey requise (ASCII imprimable, sans espace)");
    }
    const style = config.authHeader ?? "bearer";
    if (style !== "bearer" && style !== "x-api-key") configError('authHeader : "bearer" ou "x-api-key"');
    this.#authName = style === "bearer" ? "authorization" : "x-api-key";
    this.#authValue = style === "bearer" ? `Bearer ${apiKey}` : apiKey;

    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) configError("timeoutMs : entier strictement positif");
    this.#timeoutMs = timeoutMs;

    const maxRetries = config.maxRetries ?? 0;
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_RETRIES) {
      configError(`maxRetries : entier de 0 à ${MAX_RETRIES}`);
    }
    this.#maxRetries = maxRetries;
    const retryDelayMs = config.retryDelayMs ?? 500;
    if (!Number.isInteger(retryDelayMs) || retryDelayMs < 0) configError("retryDelayMs : entier positif ou nul");
    this.#retryDelayMs = retryDelayMs;

    const f = config.fetch ?? (typeof fetch === "function" ? fetch : undefined);
    if (!f) configError("fetch indisponible : utilisez Node.js 18 ou plus, ou fournissez config.fetch");
    this.#fetch = f;
  }

  /** Aucune donnée sensible dans `console.log(client)` ni dans JSON.stringify. */
  toJSON(): { baseUrl: string } {
    return { baseUrl: this.#baseUrl };
  }

  /**
   * Enregistre une demande d'envoi (202). Le SMS part plus tard, quand le téléphone est connecté.
   * Pas de nouvelle tentative par défaut ; avec `maxRetries`, la même `idempotencyKey` est rejouée.
   */
  async sendMessage(input: SendMessageInput, options: RequestOptions = {}): Promise<SendMessageResult> {
    if (!isRecord(input)) throw new SmsGatewayError("Entrée requise", { kind: "validation", code: "VALIDATION_ERROR" });
    assertPhoneNumber(input.to);
    assertMessageText(input.message);
    assertIdempotencyKey(input.idempotencyKey);
    const { status, body } = await this.#request({
      method: "POST",
      path: "/api/v1/messages",
      headers: { "idempotency-key": input.idempotencyKey, "content-type": "application/json" },
      body: { to: input.to, message: input.message },
      signal: options.signal,
    });
    if (!isRecord(body) || typeof body.messageId !== "string" || body.status !== "PENDING") {
      throw invalidResponse("envoi", status);
    }
    return { messageId: body.messageId, status: "PENDING" };
  }

  /** État d'un SMS. `404` si inconnu ou émis par une autre clé API. */
  async getMessage(messageId: string, options: RequestOptions = {}): Promise<Message> {
    assertMessageId(messageId);
    const { status, body } = await this.#request({
      method: "GET",
      path: `/api/v1/messages/${encodeURIComponent(messageId)}`,
      signal: options.signal,
    });
    if (!isMessage(body)) throw invalidResponse("message", status);
    return body;
  }

  /** Historique de la clé API, du plus récent au plus ancien. */
  async listMessages(options: ListMessagesOptions = {}): Promise<MessagePage> {
    const query = listQuery(options);
    const { status, body } = await this.#request({
      method: "GET",
      path: "/api/v1/messages",
      query,
      signal: options.signal,
    });
    if (
      !isRecord(body) ||
      !Array.isArray(body.items) ||
      !body.items.every(isMessage) ||
      typeof body.limit !== "number" ||
      typeof body.offset !== "number"
    ) {
      throw invalidResponse("historique", status);
    }
    return { items: body.items, limit: body.limit, offset: body.offset };
  }

  /** Connexion de l'agent Android et quota du jour. `connected: true` ne garantit pas l'envoi. */
  async getGatewayStatus(options: RequestOptions = {}): Promise<GatewayStatus> {
    const { status, body } = await this.#request({
      method: "GET",
      path: "/api/v1/gateway/status",
      signal: options.signal,
    });
    if (
      !isRecord(body) ||
      typeof body.connected !== "boolean" ||
      !isNullableString(body.lastHeartbeat) ||
      typeof body.dailySent !== "number" ||
      typeof body.dailyLimit !== "number"
    ) {
      throw invalidResponse("état de la passerelle", status);
    }
    return {
      connected: body.connected,
      lastHeartbeat: body.lastHeartbeat,
      dailySent: body.dailySent,
      dailyLimit: body.dailyLimit,
    };
  }

  /**
   * Interroge `getMessage` jusqu'à un statut de `until` (défaut : `DELIVERED` ou `FAILED`) ou jusqu'à
   * l'échéance globale `timeoutMs`, qui inclut le temps passé dans les requêtes HTTP : une requête en
   * cours à l'échéance est annulée, sa réponse éventuelle est ignorée, et aucune nouvelle interrogation
   * n'est lancée ensuite. Ne renvoie JAMAIS de SMS : seules des lectures sont faites.
   *
   * À l'échéance, après au moins une lecture réussie : renvoie le dernier état lu avec `timedOut: true`
   * (un `SENT` reste sans preuve de réception). Si aucune lecture n'a abouti : lève une `SmsGatewayError`
   * `kind: "timeout"`, `code: "TIMEOUT"`, dont `cause` est la dernière erreur transitoire s'il y en a eu.
   * Les erreurs transitoires (réseau, délai de requête, 5xx, 429 avec `Retry-After` respecté, réponse
   * illisible) sont absorbées ; 400, 401 et 404 sont levées. `options.signal` annule le suivi
   * (`kind: "aborted"`).
   */
  async waitForMessage(messageId: string, options: WaitForMessageOptions = {}): Promise<WaitForMessageResult> {
    assertMessageId(messageId);
    const timeoutMs = options.timeoutMs ?? 120_000;
    let interval = options.intervalMs ?? 2_000;
    const maxInterval = options.maxIntervalMs ?? 10_000;
    const factor = options.backoffFactor ?? 1.5;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) configError("timeoutMs : durée strictement positive");
    if (!Number.isFinite(interval) || interval < MIN_POLL_INTERVAL_MS) {
      configError(`intervalMs : ${MIN_POLL_INTERVAL_MS} ms au moins`);
    }
    if (!Number.isFinite(maxInterval) || maxInterval < interval) configError("maxIntervalMs : au moins intervalMs");
    if (!Number.isFinite(factor) || factor < 1) configError("backoffFactor : 1 au moins");
    const until: readonly MessageStatus[] = options.until ?? ["DELIVERED", "FAILED"];
    for (const s of until) assertStatus(s);
    const user = options.signal;
    if (user?.aborted) throw abortedError();

    // Un seul signal interne : annulation de l'appelant OU échéance globale.
    const ctl = new AbortController();
    const deadline = Date.now() + timeoutMs;
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    const onUserAbort = () => ctl.abort();
    user?.addEventListener("abort", onUserAbort, { once: true });
    let last: Message | undefined;
    let lastError: SmsGatewayError | undefined;
    try {
      for (;;) {
        // Jamais d'interrogation à ou après l'échéance.
        const remaining = deadline - Date.now();
        if (remaining <= 0 || ctl.signal.aborted) break;
        let pause = interval;
        try {
          const m = await this.getMessage(messageId, { signal: ctl.signal });
          if (ctl.signal.aborted) break; // réponse arrivée après l'échéance ou l'annulation : ignorée
          last = m;
          lastError = undefined;
          options.onPoll?.(m);
          if (until.includes(m.status)) {
            return { message: m, settled: true, timedOut: false, delivered: m.status === "DELIVERED" };
          }
        } catch (err) {
          if (user?.aborted) throw abortedError();
          if (ctl.signal.aborted) break; // échéance atteinte pendant la requête
          if (!(err instanceof SmsGatewayError) || !this.#isTransient(err)) throw err;
          lastError = err;
          if (err.httpStatus === 429 && err.retryAfterSeconds !== undefined) {
            pause = Math.max(pause, err.retryAfterSeconds * 1000);
          }
        }
        const left = deadline - Date.now();
        if (left <= 0) break;
        try {
          await sleep(Math.min(pause, left), ctl.signal);
        } catch {
          break; // annulation ou échéance pendant la pause ; l'appelant est traité ci-dessous
        }
        interval = Math.min(interval * factor, maxInterval);
      }
    } finally {
      clearTimeout(timer);
      user?.removeEventListener("abort", onUserAbort);
    }
    if (user?.aborted) throw abortedError();
    if (!last) {
      throw new SmsGatewayError(`Délai de suivi de ${timeoutMs} ms écoulé sans lecture réussie`, {
        kind: "timeout",
        code: "TIMEOUT",
        ...(lastError === undefined ? {} : { cause: lastError }),
      });
    }
    return { message: last, settled: false, timedOut: true, delivered: last.status === "DELIVERED" };
  }

  #isTransient(err: SmsGatewayError): boolean {
    return err.kind === "network" || err.kind === "timeout" || err.kind === "invalid_response" ||
      (err.kind === "http" && (err.httpStatus === 429 || err.httpStatus >= 500));
  }

  async #request(spec: RequestSpec): Promise<{ status: number; body: unknown }> {
    let delay = this.#retryDelayMs;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#attempt(spec);
      } catch (err) {
        // Nouvelle tentative : issue inconnue uniquement (réseau, délai, 5xx), jamais sur 4xx ni annulation.
        const retryable =
          err instanceof SmsGatewayError &&
          (err.kind === "network" || err.kind === "timeout" || (err.kind === "http" && err.httpStatus >= 500));
        if (!retryable || attempt >= this.#maxRetries) throw err;
        await sleep(delay, spec.signal);
        delay *= 2;
      }
    }
  }

  async #attempt(spec: RequestSpec): Promise<{ status: number; body: unknown }> {
    if (spec.signal?.aborted) throw abortedError();
    const qs = spec.query?.toString();
    const url = `${this.#baseUrl}${spec.path}${qs ? `?${qs}` : ""}`;
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": `sms-gateway-client/${SDK_VERSION}`,
      ...spec.headers,
      [this.#authName]: this.#authValue,
    };

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#timeoutMs);
    const onAbort = () => controller.abort();
    spec.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      let res: Response;
      let text: string;
      try {
        res = await this.#fetch(url, {
          method: spec.method,
          headers,
          ...(spec.body === undefined ? {} : { body: JSON.stringify(spec.body) }),
          // Jamais de redirection : elle pourrait transmettre la clé à un autre hôte.
          redirect: "error",
          signal: controller.signal,
        });
        text = await res.text();
        // Une réponse arrivée après annulation ou délai est ignorée, même si fetch ne l'a pas interrompue.
        if (spec.signal?.aborted || timedOut) throw new DOMException("aborted", "AbortError");
      } catch (err) {
        if (spec.signal?.aborted) throw abortedError();
        if (timedOut) {
          throw new SmsGatewayError(`Délai de ${this.#timeoutMs} ms dépassé : l'issue est inconnue`, {
            kind: "timeout",
            code: "TIMEOUT",
          });
        }
        const cause = isRecord(err) && isRecord(err.cause) ? err.cause : undefined;
        const detail = typeof cause?.code === "string" ? ` (${cause.code})` : "";
        throw new SmsGatewayError(`Passerelle injoignable${detail} : l'issue est inconnue`, {
          kind: "network",
          code: "NETWORK_ERROR",
          cause: err,
        });
      }

      let body: unknown;
      let parsed = false;
      if (text !== "") {
        try {
          body = JSON.parse(text);
          parsed = true;
        } catch {
          // Corps non JSON : traité plus bas selon le statut. Le texte reçu n'est jamais repris.
        }
      }

      if (!res.ok) {
        const retryAfterSeconds = parseRetryAfter(res.headers.get("retry-after"));
        const serverMessage =
          parsed && isRecord(body) && typeof body.error === "string"
            ? body.error.slice(0, MAX_ERROR_TEXT)
            : undefined;
        const code = parsed && isRecord(body) && typeof body.code === "string" ? body.code.slice(0, 64) : undefined;
        throw new SmsGatewayError(`HTTP ${res.status} : ${serverMessage ?? (res.statusText || "erreur")}`, {
          kind: "http",
          httpStatus: res.status,
          ...(code === undefined ? {} : { code }),
          ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
        });
      }
      if (!parsed) throw invalidResponse(text === "" ? "corps vide" : "JSON invalide", res.status);
      return { status: res.status, body };
    } finally {
      clearTimeout(timer);
      spec.signal?.removeEventListener("abort", onAbort);
    }
  }
}
