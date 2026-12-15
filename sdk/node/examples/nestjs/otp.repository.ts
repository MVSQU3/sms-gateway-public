// Abstraction de persistance : à implémenter avec votre ORM (TypeORM, Prisma, SQL…).
// Ce qui compte pour l'idempotence : `id` est attribué par la base à la création et ne change jamais.
export interface OtpRecord {
  /** Identifiant persistant, attribué à la création de la ligne (clé primaire). */
  id: string;
  phone: string;
  codeHash: string;
  /** `pending` : SMS pas encore confirmé accepté ; `accepted` : la passerelle a répondu 202. */
  sendState: "pending" | "accepted";
  messageId: string | null;
}

export abstract class OtpRepository {
  /** Insère la ligne et la valide (commit) AVANT tout appel à la passerelle. */
  abstract create(input: { phone: string; codeHash: string }): Promise<OtpRecord>;
  abstract markAccepted(id: string, messageId: string): Promise<void>;
  abstract findPendingSend(): Promise<OtpRecord[]>;
}
