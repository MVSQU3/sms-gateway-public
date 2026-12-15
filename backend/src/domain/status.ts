export const MESSAGE_STATUSES = ["PENDING", "PROCESSING", "SENT", "DELIVERED", "FAILED", "UNKNOWN"] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

// SENT ≠ livré (RG-04) : DELIVERED n'est atteignable que depuis SENT.
// PENDING → PROCESSING a lieu avant l'envoi au téléphone (RG-09, ADR 0009).
// PENDING → FAILED : demande expirée sans avoir été prise en charge (ADR 0007, motif EXPIRED).
// PROCESSING → UNKNOWN : aucun résultat après le délai (ADR 0012). UNKNOWN n'est pas terminal pour les
// résultats : un SENT, DELIVERED ou FAILED tardif le remplace ; jamais de retour en file.
// DELIVERED et FAILED sont terminaux.
const ALLOWED: Record<MessageStatus, readonly MessageStatus[]> = {
  PENDING: ["PROCESSING", "FAILED"],
  PROCESSING: ["SENT", "FAILED", "UNKNOWN"],
  SENT: ["DELIVERED", "FAILED"],
  DELIVERED: [],
  FAILED: [],
  UNKNOWN: ["SENT", "DELIVERED", "FAILED"],
};

export function canTransition(from: MessageStatus, to: MessageStatus): boolean {
  return ALLOWED[from].includes(to);
}

export function assertTransition(from: MessageStatus, to: MessageStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Transition interdite : ${from} -> ${to}`);
  }
}
