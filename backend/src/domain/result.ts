import { MESSAGE_STATUSES, canTransition, type MessageStatus } from "./status.js";

/** Motifs acceptés de l'agent (ADR 0009). `EXPIRED` est posé par le backend seul. */
export const FAILURE_REASONS = [
  "INVALID_NUMBER",
  "EMPTY_MESSAGE",
  "PERMISSION_DENIED",
  "SIM_ABSENT",
  "GENERIC_FAILURE",
  "RADIO_OFF",
  "NULL_PDU",
  "NO_SERVICE",
  "UNKNOWN",
  // Limites propres à l'agent (ADR 0009, complément #36) ; `DAILY_LIMIT` reste le refus du backend.
  "PREFIX_NOT_ALLOWED",
  "AGENT_DAILY_QUOTA",
  "AGENT_RATE_LIMIT",
] as const;

/** `UNKNOWN` : tâche reçue par un ancien processus de l'agent, restée sans résultat (ADR 0012). */
export type ResultStatus = "SENT" | "FAILED" | "DELIVERED" | "UNKNOWN";

export interface ResultReport {
  taskId: string;
  status: ResultStatus;
  reason?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Lit une trame `result` ; `null` si elle est mal formée. Seuls des champs contrôlés sortent :
 * rien de libre ne peut atteindre la base ou les logs (RG-10).
 */
export function parseResult(frame: Record<string, unknown>): ResultReport | null {
  const { taskId, status, reason } = frame;
  if (typeof taskId !== "string" || !UUID.test(taskId)) return null;
  if (status === "SENT" || status === "DELIVERED" || status === "UNKNOWN") return { taskId, status };
  if (status !== "FAILED") return null;
  const known = FAILURE_REASONS.find((r) => r === reason);
  return known ? { taskId, status, reason: known } : null;
}

/** Statuts depuis lesquels un résultat peut s'appliquer. Jamais PENDING : tâche non transmise. */
export function resultSources(target: ResultStatus): MessageStatus[] {
  return MESSAGE_STATUSES.filter((from) => from !== "PENDING" && canTransition(from, target));
}

export interface ResultState {
  status: MessageStatus;
  sentAt: Date | null;
  deliveredAt: Date | null;
  failureReason: string | null;
}

/**
 * `already` : rien à écrire, on réacquitte. C'est le cas d'une transition déjà enregistrée, et d'un
 * `UNKNOWN` quand un résultat au moins aussi précis existe (sinon l'agent le réémettrait sans fin).
 */
export function decideResult(current: ResultState, report: ResultReport): "apply" | "already" | "reject" {
  if (resultSources(report.status).includes(current.status)) return "apply";
  const recorded = {
    SENT: current.sentAt !== null,
    DELIVERED: current.deliveredAt !== null,
    FAILED: current.status === "FAILED" && current.failureReason === report.reason,
    UNKNOWN: current.status !== "PENDING" && current.status !== "PROCESSING",
  }[report.status];
  return recorded ? "already" : "reject";
}
