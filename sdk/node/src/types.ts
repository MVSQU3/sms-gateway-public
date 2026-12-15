/** Statuts renvoyés par la passerelle (docs/openapi.json, schéma Status). */
export const MESSAGE_STATUSES = ["PENDING", "PROCESSING", "SENT", "DELIVERED", "FAILED", "UNKNOWN"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/**
 * Statuts définitifs : plus aucun changement possible. `SENT` (réception non prouvée) et
 * `UNKNOWN` (résultat inconnu, remplaçable par un résultat tardif) n'en font PAS partie.
 */
export const FINAL_STATUSES = ["DELIVERED", "FAILED"] as const satisfies readonly MessageStatus[];

export function isFinalStatus(status: MessageStatus): boolean {
  return (FINAL_STATUSES as readonly string[]).includes(status);
}

/** Motifs d'échec connus (docs/integration.md) ; la passerelle peut en ajouter, d'où `string`. */
export type FailureReason =
  | "EXPIRED"
  | "PREFIX_NOT_ALLOWED"
  | "AGENT_RATE_LIMIT"
  | "AGENT_DAILY_QUOTA"
  | "PERMISSION_DENIED"
  | "SIM_ABSENT"
  | "RADIO_OFF"
  | "NO_SERVICE"
  | "INVALID_NUMBER"
  | "EMPTY_MESSAGE"
  | "GENERIC_FAILURE"
  | "NULL_PDU"
  | "UNKNOWN"
  | (string & {});

export interface SmsGatewayConfig {
  /** URL de la passerelle, ex. `https://sms.example.com` (http ou https, sans identifiants). */
  baseUrl: string;
  /** Clé API (`smsgw_…`). Réservée aux backends : ne jamais l'exposer à un navigateur ou une app mobile. */
  apiKey: string;
  /** Délai maximal par requête HTTP, en ms. Défaut : 10 000. */
  timeoutMs?: number;
  /** En-tête d'authentification. Défaut : `bearer` (`Authorization: Bearer`). */
  authHeader?: "bearer" | "x-api-key";
  /** Implémentation de `fetch` (tests, proxy). Défaut : `fetch` global de Node.js. */
  fetch?: typeof fetch;
  /**
   * Nouvelles tentatives après une erreur réseau, un délai dépassé ou une réponse 5xx. Défaut : 0 (aucune).
   * Pour un envoi, la clé d'idempotence est toujours réutilisée à l'identique. Jamais de nouvelle
   * tentative sur 4xx ni sur un statut de SMS (`UNKNOWN`, `FAILED`, `SENT`). Maximum : 5.
   */
  maxRetries?: number;
  /** Pause avant la 1re nouvelle tentative, doublée à chaque suivante, en ms. Défaut : 500. */
  retryDelayMs?: number;
}

export interface RequestOptions {
  /** Annule la requête (ou le suivi en cours) : erreur `kind: "aborted"`. */
  signal?: AbortSignal | undefined;
}

export interface SendMessageInput {
  /** Numéro E.164 strict : `+` suivi de 8 à 15 chiffres, premier chiffre non nul. */
  to: string;
  /** Texte non vide, 1600 unités UTF-16 au plus (`String.length`). */
  message: string;
  /**
   * Clé d'idempotence, 1 à 255 caractères ASCII imprimables. UNE clé par intention d'envoi,
   * enregistrée par votre application AVANT l'appel et réutilisée à l'identique pour tout rejeu.
   * Le SDK n'en génère jamais.
   */
  idempotencyKey: string;
}

export interface SendMessageResult {
  messageId: string;
  /** Toujours `PENDING` à l'enregistrement, y compris lors d'un rejeu : lisez l'état réel avec `getMessage`. */
  status: "PENDING";
}

export interface Message {
  messageId: string;
  /** Numéro du destinataire. Le texte du message n'est jamais renvoyé par la passerelle. */
  to: string;
  status: MessageStatus;
  failureReason: FailureReason | null;
  /** Dates ISO 8601, telles que renvoyées par la passerelle. */
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
}

export interface ListMessagesOptions extends RequestOptions {
  /** 1 à 100. Défaut serveur : 20. */
  limit?: number;
  /** Entier ≥ 0. Défaut serveur : 0. */
  offset?: number;
  status?: MessageStatus;
  /** Borne basse incluse. `Date` ou chaîne ISO 8601 (sans fuseau : UTC). */
  from?: Date | string;
  /** Borne haute exclue, strictement après `from`. */
  to?: Date | string;
}

export interface MessagePage {
  items: Message[];
  limit: number;
  offset: number;
}

export interface GatewayStatus {
  /** L'agent Android est connecté (heartbeat récent). Ne garantit pas l'envoi. */
  connected: boolean;
  lastHeartbeat: string | null;
  /** Demandes acceptées depuis minuit local, toutes clés confondues. */
  dailySent: number;
  dailyLimit: number;
}

export interface WaitForMessageOptions extends RequestOptions {
  /**
   * Échéance globale du suivi, en ms, requêtes HTTP comprises (strictement positive). Défaut : 120 000.
   * Elle s'applique en plus du `timeoutMs` du client, qui borne chaque requête.
   */
  timeoutMs?: number;
  /** Intervalle initial entre deux interrogations, en ms. Défaut : 2 000 (minimum 100). */
  intervalMs?: number;
  /** Plafond de l'intervalle, en ms. Défaut : 10 000. */
  maxIntervalMs?: number;
  /** Facteur d'allongement de l'intervalle. Défaut : 1,5 (1 = intervalle fixe). */
  backoffFactor?: number;
  /**
   * Statuts qui arrêtent le suivi. Défaut : `DELIVERED` et `FAILED`. Ajouter `SENT` ou `UNKNOWN`
   * arrête le suivi plus tôt ; cela ne transforme pas ces statuts en preuve de réception.
   */
  until?: readonly MessageStatus[];
  /** Appelé après chaque lecture réussie (journalisation de progression sans données sensibles). */
  onPoll?: (message: Message) => void;
}

export interface WaitForMessageResult {
  /** Dernier état lu. */
  message: Message;
  /** `true` si le suivi s'est arrêté sur un statut de `until` ; `false` si le délai est écoulé. */
  settled: boolean;
  /** `true` si le délai est écoulé avant d'atteindre un statut de `until`. */
  timedOut: boolean;
  /** `true` seulement si `message.status` est `DELIVERED`, seule preuve de réception. */
  delivered: boolean;
}
