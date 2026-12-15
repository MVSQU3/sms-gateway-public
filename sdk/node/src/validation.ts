import { SmsGatewayError } from "./errors.js";
import { MESSAGE_STATUSES, type ListMessagesOptions, type MessageStatus } from "./types.js";

// Mêmes règles que le backend (backend/src/domain/phone.ts, RG-01) : aucune normalisation.
const E164 = /^\+[1-9][0-9]{7,14}$/;
/** Plafond du backend et de l'agent Android, en unités UTF-16 (`String.length`). */
export const MAX_MESSAGE_LENGTH = 1600;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Même grammaire de dates que le backend (parseDateParam).
const DATE_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function invalid(message: string): never {
  throw new SmsGatewayError(message, { kind: "validation", code: "VALIDATION_ERROR" });
}

// Les messages ne reprennent jamais la valeur reçue (numéro, texte, clé).

export function assertPhoneNumber(to: unknown): asserts to is string {
  if (typeof to !== "string" || !E164.test(to)) {
    invalid("Numéro hors format E.164 : « + » suivi de 8 à 15 chiffres, premier chiffre non nul");
  }
}

export function assertMessageText(message: unknown): asserts message is string {
  if (typeof message !== "string" || message.trim().length === 0) invalid("Message vide");
  if (message.length > MAX_MESSAGE_LENGTH) {
    invalid(`Message trop long (${MAX_MESSAGE_LENGTH} caractères UTF-16 au plus)`);
  }
}

export function assertIdempotencyKey(key: unknown): asserts key is string {
  if (typeof key !== "string" || key.length < 1 || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    invalid(`idempotencyKey requise (1 à ${MAX_IDEMPOTENCY_KEY_LENGTH} caractères)`);
  }
  // Valeur d'en-tête HTTP : ASCII imprimable, sans espace en bordure (fetch les retirerait en silence).
  if (!/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(key)) {
    invalid("idempotencyKey : ASCII imprimable uniquement, sans espace au début ni à la fin");
  }
}

export function assertMessageId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !UUID_RE.test(id)) invalid("messageId invalide (UUID attendu)");
}

function isMessageStatus(v: unknown): v is MessageStatus {
  return typeof v === "string" && (MESSAGE_STATUSES as readonly string[]).includes(v);
}

export function assertStatus(status: unknown): asserts status is MessageStatus {
  if (!isMessageStatus(status)) invalid(`status invalide (${MESSAGE_STATUSES.join(", ")})`);
}

/** Instant d'une borne, comme le backend (parseDateParam) : sans fuseau explicite, l'heure est lue en UTC. */
function toInstant(v: string): number {
  const naive = v.length > 10 && !/(Z|[+-]\d{2}:?\d{2})$/.test(v);
  return new Date(naive ? `${v.replace(" ", "T")}Z` : v).getTime();
}

/** Valide une borne et renvoie sa valeur à envoyer ainsi que son instant en ms. */
function dateParam(name: string, v: Date | string): { value: string; at: number } {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) invalid(`« ${name} » : date invalide`);
    return { value: v.toISOString(), at: v.getTime() };
  }
  if (typeof v !== "string" || !DATE_RE.test(v)) invalid(`« ${name} » : date ISO 8601 attendue`);
  const at = toInstant(v);
  if (Number.isNaN(at)) invalid(`« ${name} » : date ISO 8601 attendue`);
  return { value: v, at };
}

/** Valide les filtres d'historique et renvoie les paramètres de requête, dans un ordre stable. */
export function listQuery(o: ListMessagesOptions): URLSearchParams {
  const q = new URLSearchParams();
  if (o.limit !== undefined) {
    if (!Number.isInteger(o.limit) || o.limit < 1 || o.limit > 100) invalid("« limit » : entier de 1 à 100");
    q.set("limit", String(o.limit));
  }
  if (o.offset !== undefined) {
    if (!Number.isInteger(o.offset) || o.offset < 0 || o.offset > 999_999_999) {
      invalid("« offset » : entier positif ou nul");
    }
    q.set("offset", String(o.offset));
  }
  if (o.status !== undefined) {
    assertStatus(o.status);
    q.set("status", o.status);
  }
  const from = o.from === undefined ? undefined : dateParam("from", o.from);
  const to = o.to === undefined ? undefined : dateParam("to", o.to);
  // Comparaison des instants normalisés, quelle que soit la combinaison Date / chaîne.
  if (from !== undefined && to !== undefined && from.at >= to.at) {
    invalid("Période invalide : « from » doit précéder « to »");
  }
  if (from !== undefined) q.set("from", from.value);
  if (to !== undefined) q.set("to", to.value);
  return q;
}
