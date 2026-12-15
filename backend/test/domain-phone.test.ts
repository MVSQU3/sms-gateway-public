import { describe, expect, it } from "vitest";
import { MAX_MESSAGE_LENGTH, validateMessage, validatePhoneNumber } from "../src/domain/phone.js";

describe("validatePhoneNumber", () => {
  it.each([
    ["un numéro ivoirien courant", "+2250712345678"],
    ["8 chiffres (minimum)", "+12345678"],
    ["15 chiffres (maximum)", "+123456789012345"],
  ])("accepte %s et le renvoie inchangé", (_nom, input) => {
    expect(validatePhoneNumber(input)).toEqual({ valid: true, e164: input });
  });

  it.each([
    ["7 chiffres (trop court)", "+1234567"],
    ["16 chiffres (trop long)", "+1234567890123456"],
    ["un indicatif commençant par 0", "+0123456789"],
    ["l'absence de +", "2250712345678"],
    ["le préfixe 00 à la place de +", "002250712345678"],
    ["des espaces internes", "+225 07 12 34 56 78"],
    ["des tirets", "+225-07-12-34-56-78"],
    ["des lettres", "+22507abc5678"],
    ["une chaîne vide", ""],
    ["un + seul", "+"],
    ["un saut de ligne final", "+2250712345678\n"],
    ["un double +", "++2250712345678"],
    ["des espaces autour", " +2250712345678 "],
  ])("rejette %s", (_nom, input) => {
    const result = validatePhoneNumber(input);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.reason).toEqual(expect.any(String));
      expect(result.reason.length).toBeGreaterThan(0);
    }
  });

  it("ne normalise jamais l'entrée", () => {
    expect(validatePhoneNumber(" +2250712345678").valid).toBe(false);
  });
});

describe("validateMessage", () => {
  it("accepte un texte et le renvoie inchangé", () => {
    expect(validateMessage("Bonjour")).toEqual({ valid: true, text: "Bonjour" });
  });

  it("conserve les espaces autour d'un texte non vide", () => {
    expect(validateMessage("  salut \n")).toEqual({ valid: true, text: "  salut \n" });
  });

  it.each([
    ["vide", ""],
    ["des espaces seuls", "   "],
    ["des blancs seuls (tabulation, saut de ligne)", " \t\n "],
  ])("rejette un message %s", (_nom, input) => {
    const result = validateMessage(input);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.reason.length).toBeGreaterThan(0);
    }
  });

  // Le plafond est celui de l'agent (MAX_BODY_LENGTH de TaskRunner.kt, environ 10 segments).
  it("fixe le plafond à 1 600 caractères, comme l'agent", () => {
    expect(MAX_MESSAGE_LENGTH).toBe(1600);
  });

  it("accepte un message de exactement 1 600 caractères", () => {
    const text = "a".repeat(1600);
    expect(validateMessage(text)).toEqual({ valid: true, text });
  });

  it("rejette un message de 1 601 caractères sans reprendre le texte", () => {
    const secret = "OTP-424242-secret";
    const result = validateMessage(secret + "a".repeat(1601 - secret.length));
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.reason).toMatch(/1600/);
      expect(result.reason).not.toContain(secret);
    }
  });

  // `length` compte des unités UTF-16, comme `String.length` en Kotlin : un émoji en vaut deux.
  it("compte en unités UTF-16 comme l'agent (un émoji vaut 2)", () => {
    expect(validateMessage("😀".repeat(800)).valid).toBe(true);
    expect(validateMessage("😀".repeat(801)).valid).toBe(false);
  });
});
