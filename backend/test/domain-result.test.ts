import { describe, expect, it } from "vitest";
import { FAILURE_REASONS, decideResult, parseResult, resultSources } from "../src/domain/result.js";
import type { MessageStatus } from "../src/domain/status.js";

const ID = "3f2b8c1e-9a4d-4e6f-8b21-0c5d7e9a1f34";
const REASONS = [
  "INVALID_NUMBER",
  "EMPTY_MESSAGE",
  "PERMISSION_DENIED",
  "SIM_ABSENT",
  "GENERIC_FAILURE",
  "RADIO_OFF",
  "NULL_PDU",
  "NO_SERVICE",
  "UNKNOWN",
  "PREFIX_NOT_ALLOWED",
  "AGENT_DAILY_QUOTA",
  "AGENT_RATE_LIMIT",
];

const frame = (fields: Record<string, unknown>) => ({ v: 1, type: "result", taskId: ID, ...fields });

describe("motifs d'échec acceptés de l'agent", () => {
  it("sont exactement les douze codes de l'ADR 0009, sans EXPIRED", () => {
    expect([...FAILURE_REASONS].sort()).toEqual([...REASONS].sort());
    expect(FAILURE_REASONS).not.toContain("EXPIRED");
  });
});

describe("lecture d'un résultat de l'agent", () => {
  it.each(["SENT", "DELIVERED"])("lit un résultat %s", (status) => {
    expect(parseResult(frame({ status }))).toStrictEqual({ taskId: ID, status });
  });

  it.each(REASONS)("lit un résultat FAILED avec le motif %s", (reason) => {
    expect(parseResult(frame({ status: "FAILED", reason }))).toStrictEqual({ taskId: ID, status: "FAILED", reason });
  });

  it.each(["SENT", "DELIVERED"])("écarte le motif d'un résultat %s", (status) => {
    for (const reason of ["RADIO_OFF", "texte libre", 42]) {
      expect(parseResult(frame({ status, reason }))).toStrictEqual({ taskId: ID, status });
    }
  });

  it("ne conserve aucun champ supplémentaire, notamment le texte du message", () => {
    expect(parseResult(frame({ status: "SENT", body: "SECRET", to: "+33612345678" }))).toStrictEqual({
      taskId: ID,
      status: "SENT",
    });
  });

  it.each<[string, unknown]>([
    ["absent", undefined],
    ["nul", null],
    ["numérique", 42],
    ["un tableau contenant un UUID", [ID]],
    ["un objet", { id: ID }],
    ["vide", ""],
    ["un texte quelconque", "abc"],
    ["un UUID tronqué", ID.slice(0, -1)],
    ["un UUID suivi d'un caractère", `${ID}0`],
    ["un UUID précédé d'une espace", ` ${ID}`],
  ])("rejette un identifiant de tâche %s", (_name, taskId) => {
    expect(parseResult(frame({ taskId, status: "SENT" }))).toBeNull();
  });

  it.each<[string, unknown]>([
    ["absent", undefined],
    ["PENDING", "PENDING"],
    ["PROCESSING", "PROCESSING"],
    ["en minuscules", "sent"],
    ["inconnu", "LOST"],
    ["numérique", 1],
    ["un tableau", ["SENT"]],
  ])("rejette un statut %s", (_name, status) => {
    expect(parseResult(frame({ status }))).toBeNull();
  });

  it.each<[string, unknown]>([
    ["absent", undefined],
    ["nul", null],
    ["EXPIRED (réservé au backend)", "EXPIRED"],
    ["en texte libre", "java.lang.Exception: échec"],
    ["en minuscules", "radio_off"],
    ["UNKNOWN_<code> non converti", "UNKNOWN_133"],
    ["de plafond inconnu", "AGENT_LIMIT"],
    ["de plafond en minuscules", "agent_rate_limit"],
    ["DAILY_LIMIT (réservé au backend)", "DAILY_LIMIT"],
    ["vide", ""],
    ["numérique", 1],
    ["un tableau", ["RADIO_OFF"]],
  ])("rejette un échec au motif %s", (_name, reason) => {
    expect(parseResult(frame({ status: "FAILED", reason }))).toBeNull();
  });
});

type Current = Parameters<typeof decideResult>[0];
type Report = Parameters<typeof decideResult>[1];

const AT = new Date("2026-11-25T10:00:00Z");
const state = (status: MessageStatus, extra: Partial<Current> = {}): Current => ({
  status,
  sentAt: null,
  deliveredAt: null,
  failureReason: null,
  ...extra,
});

const STATES: Record<string, Current> = {
  "PENDING": state("PENDING"),
  "PROCESSING": state("PROCESSING"),
  "SENT": state("SENT", { sentAt: AT }),
  "DELIVERED": state("DELIVERED", { sentAt: AT, deliveredAt: AT }),
  "FAILED (RADIO_OFF) jamais envoyé": state("FAILED", { failureReason: "RADIO_OFF" }),
  "FAILED (RADIO_OFF) après SENT": state("FAILED", { sentAt: AT, failureReason: "RADIO_OFF" }),
  "FAILED (EXPIRED)": state("FAILED", { failureReason: "EXPIRED" }),
};

const REPORTS: Record<string, Report> = {
  "SENT": { taskId: ID, status: "SENT" },
  "DELIVERED": { taskId: ID, status: "DELIVERED" },
  "FAILED (RADIO_OFF)": { taskId: ID, status: "FAILED", reason: "RADIO_OFF" },
  "FAILED (NO_SERVICE)": { taskId: ID, status: "FAILED", reason: "NO_SERVICE" },
};

// [état courant, résultat reçu, décision attendue]
const DECISIONS: Array<[string, string, "apply" | "already" | "reject"]> = [
  ["PENDING", "SENT", "reject"],
  ["PENDING", "DELIVERED", "reject"],
  ["PENDING", "FAILED (RADIO_OFF)", "reject"],
  ["PENDING", "FAILED (NO_SERVICE)", "reject"],
  ["PROCESSING", "SENT", "apply"],
  ["PROCESSING", "DELIVERED", "reject"],
  ["PROCESSING", "FAILED (RADIO_OFF)", "apply"],
  ["PROCESSING", "FAILED (NO_SERVICE)", "apply"],
  ["SENT", "SENT", "already"],
  ["SENT", "DELIVERED", "apply"],
  ["SENT", "FAILED (RADIO_OFF)", "apply"],
  ["SENT", "FAILED (NO_SERVICE)", "apply"],
  ["DELIVERED", "SENT", "already"],
  ["DELIVERED", "DELIVERED", "already"],
  ["DELIVERED", "FAILED (RADIO_OFF)", "reject"],
  ["DELIVERED", "FAILED (NO_SERVICE)", "reject"],
  ["FAILED (RADIO_OFF) jamais envoyé", "SENT", "reject"],
  ["FAILED (RADIO_OFF) jamais envoyé", "DELIVERED", "reject"],
  ["FAILED (RADIO_OFF) jamais envoyé", "FAILED (RADIO_OFF)", "already"],
  ["FAILED (RADIO_OFF) jamais envoyé", "FAILED (NO_SERVICE)", "reject"],
  ["FAILED (RADIO_OFF) après SENT", "SENT", "already"],
  ["FAILED (RADIO_OFF) après SENT", "DELIVERED", "reject"],
  ["FAILED (RADIO_OFF) après SENT", "FAILED (RADIO_OFF)", "already"],
  ["FAILED (RADIO_OFF) après SENT", "FAILED (NO_SERVICE)", "reject"],
  ["FAILED (EXPIRED)", "SENT", "reject"],
  ["FAILED (EXPIRED)", "DELIVERED", "reject"],
  ["FAILED (EXPIRED)", "FAILED (RADIO_OFF)", "reject"],
  ["FAILED (EXPIRED)", "FAILED (NO_SERVICE)", "reject"],
];

describe("décision sur un résultat reçu", () => {
  it.each(DECISIONS)("demande %s, résultat %s : %s", (current, report, expected) => {
    expect(decideResult(STATES[current]!, REPORTS[report]!)).toBe(expected);
  });
});

// Statut UNKNOWN remonté par l'agent (#35, ADR 0012). Le cast devient inutile quand ResultStatus l'inclut.
describe("résultat UNKNOWN de l'agent", () => {
  const unknown: Report = { taskId: ID, status: "UNKNOWN" as Report["status"] };

  it("est lu sans motif", () => {
    expect(parseResult(frame({ status: "UNKNOWN" }))).toStrictEqual({ taskId: ID, status: "UNKNOWN" });
  });

  it.each<[string, unknown]>([
    ["énuméré", "RADIO_OFF"],
    ["en texte libre", "texte libre"],
    ["numérique", 42],
  ])("est lu en ignorant un motif %s", (_name, reason) => {
    expect(parseResult(frame({ status: "UNKNOWN", reason }))).toStrictEqual({ taskId: ID, status: "UNKNOWN" });
  });

  it("ne s'applique que depuis PROCESSING", () => {
    expect(resultSources(unknown.status)).toEqual(["PROCESSING"]);
  });

  const states: Record<string, Current> = { ...STATES, UNKNOWN: state("UNKNOWN") };

  it.each<[string, "apply" | "already" | "reject"]>([
    ["PENDING", "reject"],
    ["PROCESSING", "apply"],
    ["SENT", "already"],
    ["DELIVERED", "already"],
    ["FAILED (RADIO_OFF) jamais envoyé", "already"],
    ["FAILED (RADIO_OFF) après SENT", "already"],
    ["FAILED (EXPIRED)", "already"],
    ["UNKNOWN", "already"],
  ])("demande %s : %s", (current, expected) => {
    expect(decideResult(states[current]!, unknown)).toBe(expected);
  });

  it.each(Object.keys(REPORTS))("un résultat %s arrivant après UNKNOWN est appliqué", (report) => {
    expect(decideResult(state("UNKNOWN"), REPORTS[report]!)).toBe("apply");
  });
});
