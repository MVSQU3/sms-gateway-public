import { describe, expect, it } from "vitest";
import {
  MESSAGE_STATUSES,
  assertTransition,
  canTransition,
  type MessageStatus,
} from "../src/domain/status.js";

const ALL: MessageStatus[] = ["PENDING", "PROCESSING", "SENT", "DELIVERED", "FAILED", "UNKNOWN"];

const AUTORISEES: Array<[MessageStatus, MessageStatus]> = [
  ["PENDING", "PROCESSING"],
  ["PENDING", "FAILED"], // expiration (#24)
  ["PROCESSING", "SENT"],
  ["PROCESSING", "FAILED"],
  ["SENT", "DELIVERED"],
  ["SENT", "FAILED"],
  ["PROCESSING", "UNKNOWN"], // résultat ambigu (#32, ADR 0012)
  ["UNKNOWN", "SENT"],
  ["UNKNOWN", "DELIVERED"],
  ["UNKNOWN", "FAILED"],
];

const EXPECTED = Object.fromEntries(
  ALL.map((from) => [
    from,
    Object.fromEntries(ALL.map((to) => [to, AUTORISEES.some(([f, t]) => f === from && t === to)])),
  ]),
) as Record<MessageStatus, Record<MessageStatus, boolean>>;

describe("MESSAGE_STATUSES", () => {
  it("contient exactement les six statuts", () => {
    expect([...MESSAGE_STATUSES].sort()).toEqual([...ALL].sort());
  });
});

describe("canTransition", () => {
  for (const from of ALL) {
    for (const to of ALL) {
      const attendu = EXPECTED[from][to];
      it(`${from} -> ${to} est ${attendu ? "autorisée" : "refusée"}`, () => {
        expect(canTransition(from, to)).toBe(attendu);
      });
    }
  }

  it.each(["DELIVERED", "FAILED"] as const)(
    "%s est terminal : aucune sortie possible",
    (terminal) => {
      for (const to of ALL) {
        expect(canTransition(terminal, to)).toBe(false);
      }
    },
  );
});

describe("statut UNKNOWN", () => {
  it.each(["PENDING", "PROCESSING"] as const)("UNKNOWN -> %s est interdite (jamais de renvoi)", (to) => {
    expect(canTransition("UNKNOWN", to)).toBe(false);
    expect(() => assertTransition("UNKNOWN", to)).toThrow(/UNKNOWN/);
  });

  it.each(["PENDING", "SENT", "DELIVERED"] as const)("%s -> UNKNOWN est interdite", (from) => {
    expect(canTransition(from, "UNKNOWN")).toBe(false);
  });

  it("UNKNOWN n'est pas terminal : un résultat tardif est accepté", () => {
    expect(() => assertTransition("UNKNOWN", "SENT")).not.toThrow();
    expect(() => assertTransition("UNKNOWN", "DELIVERED")).not.toThrow();
    expect(() => assertTransition("UNKNOWN", "FAILED")).not.toThrow();
  });
});

describe("assertTransition", () => {
  it("ne lève rien pour une transition autorisée", () => {
    expect(() => assertTransition("PENDING", "PROCESSING")).not.toThrow();
    expect(() => assertTransition("PROCESSING", "SENT")).not.toThrow();
    expect(() => assertTransition("SENT", "DELIVERED")).not.toThrow();
  });

  it("autorise PENDING -> FAILED (demande expirée)", () => {
    expect(() => assertTransition("PENDING", "FAILED")).not.toThrow();
  });

  it("lève une erreur pour PENDING -> DELIVERED", () => {
    expect(() => assertTransition("PENDING", "DELIVERED")).toThrow(Error);
  });

  it("lève une erreur pour PENDING -> SENT (PROCESSING obligatoire)", () => {
    expect(() => assertTransition("PENDING", "SENT")).toThrow(/PENDING.*SENT/);
  });

  it("lève une erreur pour un retour en arrière", () => {
    expect(() => assertTransition("SENT", "PENDING")).toThrow(Error);
  });

  it("lève une erreur depuis un statut terminal", () => {
    expect(() => assertTransition("DELIVERED", "FAILED")).toThrow(Error);
    expect(() => assertTransition("FAILED", "SENT")).toThrow(Error);
  });

  it("nomme les deux statuts dans le message d'erreur", () => {
    expect(() => assertTransition("PENDING", "DELIVERED")).toThrow(/PENDING.*DELIVERED/);
  });
});
