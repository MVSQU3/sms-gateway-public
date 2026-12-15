/**
 * Nature d'une erreur :
 * - `http` : la passerelle a répondu avec un statut non 2xx ;
 * - `network` : pas de réponse (connexion refusée, DNS, coupure) ;
 * - `timeout` : `timeoutMs` écoulé ;
 * - `aborted` : annulée par votre `AbortSignal` ;
 * - `invalid_response` : réponse 2xx dont le corps n'est pas le JSON attendu ;
 * - `validation` : entrée refusée localement, aucune requête envoyée.
 */
export type SmsGatewayErrorKind = "http" | "network" | "timeout" | "aborted" | "invalid_response" | "validation";

export interface SmsGatewayErrorInit {
  kind: SmsGatewayErrorKind;
  httpStatus?: number;
  code?: string;
  retryAfterSeconds?: number;
  cause?: unknown;
}

/**
 * Erreur unique du SDK. Ne contient jamais la clé API, le texte du SMS ni le corps de la requête.
 * `httpStatus` vaut 0 lorsqu'aucune réponse HTTP n'a été reçue.
 */
export class SmsGatewayError extends Error {
  readonly kind: SmsGatewayErrorKind;
  /** Statut HTTP ; 0 si aucune réponse (réseau, délai, annulation, validation locale). */
  readonly httpStatus: number;
  /** `DAILY_LIMIT` (renvoyé par la passerelle) ou code client : `TIMEOUT`, `NETWORK_ERROR`, `ABORTED`, `INVALID_RESPONSE`, `VALIDATION_ERROR`. */
  readonly code?: string;
  /** Valeur de l'en-tête `Retry-After`, en secondes entières. */
  readonly retryAfterSeconds?: number;

  constructor(message: string, init: SmsGatewayErrorInit) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "SmsGatewayError";
    this.kind = init.kind;
    this.httpStatus = init.httpStatus ?? 0;
    if (init.code !== undefined) this.code = init.code;
    if (init.retryAfterSeconds !== undefined) this.retryAfterSeconds = init.retryAfterSeconds;
  }

  /** 429 `DAILY_LIMIT` : quota du jour atteint, rien n'a été créé. Réessayer après `retryAfterSeconds` (minuit). */
  get isDailyLimit(): boolean {
    return this.httpStatus === 429 && this.code === "DAILY_LIMIT";
  }

  /** 429 sans `DAILY_LIMIT` : limitation de débit. Réessayer après `retryAfterSeconds`, avec la même clé. */
  get isRateLimited(): boolean {
    return this.httpStatus === 429 && this.code !== "DAILY_LIMIT";
  }

  /** 401 : clé API absente, invalide ou révoquée. */
  get isAuthError(): boolean {
    return this.httpStatus === 401;
  }

  /** 404 : SMS introuvable ou appartenant à une autre clé. */
  get isNotFound(): boolean {
    return this.httpStatus === 404;
  }

  /** 409 : clé d'idempotence déjà utilisée pour un autre destinataire. */
  get isIdempotencyConflict(): boolean {
    return this.httpStatus === 409;
  }

  /**
   * L'issue est inconnue (réseau, délai, 5xx, réponse 2xx illisible) : la demande a pu être enregistrée.
   * Rejouez avec LA MÊME clé d'idempotence, jamais avec une nouvelle.
   */
  get isOutcomeUnknown(): boolean {
    return (
      this.kind === "network" ||
      this.kind === "timeout" ||
      this.kind === "invalid_response" ||
      (this.kind === "http" && this.httpStatus >= 500)
    );
  }
}
