export interface Config {
  port: number;
  host: string;
  logLevel: string;
  databaseUrl: string | undefined;
  /** Requêtes autorisées par clé API et par fenêtre (RATE_LIMIT_MAX, défaut 60). */
  rateLimitMax: number;
  /** Durée de la fenêtre en ms (RATE_LIMIT_WINDOW_MS, défaut 60000). */
  rateLimitWindowMs: number;
  /** Échecs d'authentification tolérés par adresse et par fenêtre (AUTH_FAILURE_MAX, défaut 60). */
  authFailureMax: number;
  /** Proxys de confiance pour X-Forwarded-For (TRUST_PROXY : adresses, CIDR ou "uniquelocal"). Absent : aucun. */
  trustProxy?: string;
  /** Intervalle de heartbeat attendu de l'agent en ms (AGENT_HEARTBEAT_MS, défaut 30000). */
  agentHeartbeatMs: number;
  /** Âge au-delà duquel une demande PENDING expire et perd son texte (BODY_RETENTION_MS, défaut 24 h). */
  bodyRetentionMs: number;
  /** Délai sans résultat au-delà duquel une demande PROCESSING passe UNKNOWN (UNKNOWN_AFTER_MS, défaut 10 min). */
  unknownAfterMs: number;
  /** Demandes acceptées par jour, toutes clés confondues (DAILY_LIMIT, défaut 200). Au-delà : 429 DAILY_LIMIT (RG-12). */
  dailyLimit: number;
  /** Fuseau IANA qui borne le jour de la limite, minuit local (DAILY_LIMIT_TZ, défaut Europe/Paris). */
  dailyLimitTz: string;
}

function parseTimeZone(raw: string | undefined): string {
  const tz = raw ?? "Europe/Paris";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    throw new Error(`DAILY_LIMIT_TZ invalide : "${tz}" (nom de fuseau IANA attendu)`);
  }
  return tz;
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined) return 3000;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`PORT invalide : "${raw}"`);
  }
  const port = Number(raw);
  if (port < 1 || port > 65535) {
    throw new Error(`PORT hors plage (1-65535) : ${port}`);
  }
  return port;
}

function parsePositiveInt(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  if (!/^\d{1,9}$/.test(raw) || Number(raw) < 1) {
    throw new Error(`${name} invalide : "${raw}" (entier strictement positif attendu)`);
  }
  return Number(raw);
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    rateLimitMax: parsePositiveInt("RATE_LIMIT_MAX", env.RATE_LIMIT_MAX, 60),
    rateLimitWindowMs: parsePositiveInt("RATE_LIMIT_WINDOW_MS", env.RATE_LIMIT_WINDOW_MS, 60000),
    authFailureMax: parsePositiveInt("AUTH_FAILURE_MAX", env.AUTH_FAILURE_MAX, 60),
    trustProxy: env.TRUST_PROXY?.trim() || undefined,
    agentHeartbeatMs: parsePositiveInt("AGENT_HEARTBEAT_MS", env.AGENT_HEARTBEAT_MS, 30000),
    bodyRetentionMs: parsePositiveInt("BODY_RETENTION_MS", env.BODY_RETENTION_MS, 86_400_000),
    unknownAfterMs: parsePositiveInt("UNKNOWN_AFTER_MS", env.UNKNOWN_AFTER_MS, 600_000),
    dailyLimit: parsePositiveInt("DAILY_LIMIT", env.DAILY_LIMIT, 200),
    dailyLimitTz: parseTimeZone(env.DAILY_LIMIT_TZ),
    port: parsePort(env.PORT),
    host: env.HOST ?? "127.0.0.1",
    logLevel: env.LOG_LEVEL ?? "info",
    databaseUrl: env.DATABASE_URL,
  };
}
