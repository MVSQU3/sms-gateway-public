// RG-01 : '+' suivi de 8 à 15 chiffres, premier chiffre non nul. Aucune normalisation de l'entrée.
// Identique à PhoneNumber.kt (Android) et au CHECK de la migration.
const E164 = /^\+[1-9][0-9]{7,14}$/;

export type PhoneValidation =
  | { valid: true; e164: string }
  | { valid: false; reason: string };

export function validatePhoneNumber(input: string): PhoneValidation {
  // `$` JS ne tolère pas le saut de ligne final (sans flag m) : pas de contournement.
  if (E164.test(input)) return { valid: true, e164: input };
  return {
    valid: false,
    reason: "Numéro hors format E.164 : « + » suivi de 8 à 15 chiffres",
  };
}

export type MessageValidation =
  | { valid: true; text: string }
  | { valid: false; reason: string };

/**
 * Plafond d'un message, aligné sur celui de l'agent (MAX_BODY_LENGTH de TaskRunner.kt, environ 10 segments).
 * `length` compte des unités UTF-16 comme `String.length` en Kotlin : un émoji en vaut deux. Sans ce plafond
 * ici, un message trop long serait accepté (202) puis refusé par le téléphone (GENERIC_FAILURE).
 */
export const MAX_MESSAGE_LENGTH = 1600;

export function validateMessage(input: string): MessageValidation {
  if (input.trim().length === 0) {
    return { valid: false, reason: "Message vide" };
  }
  // La raison ne reprend jamais le texte reçu (ADR 0007).
  if (input.length > MAX_MESSAGE_LENGTH) {
    return { valid: false, reason: `Message trop long (${MAX_MESSAGE_LENGTH} caractères au plus)` };
  }
  return { valid: true, text: input };
}
