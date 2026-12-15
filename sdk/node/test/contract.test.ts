// Cohérence avec docs/openapi.json, référence du contrat. Ignoré si le SDK est extrait du dépôt.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_IDEMPOTENCY_KEY_LENGTH, MAX_MESSAGE_LENGTH, MESSAGE_STATUSES } from "sms-gateway-client";

const path = fileURLToPath(new URL("../../../docs/openapi.json", import.meta.url));

describe.skipIf(!existsSync(path))("contrat OpenAPI", () => {
  const spec = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};

  it("statuts identiques", () => {
    expect([...spec.components.schemas.Status.enum].sort()).toEqual([...MESSAGE_STATUSES].sort());
  });

  it("mêmes routes et mêmes bornes", () => {
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(["/api/v1/messages", "/api/v1/messages/{id}", "/api/v1/gateway/status"]),
    );
    const post = spec.paths["/api/v1/messages"].post;
    expect(post.parameters[0].schema.maxLength).toBe(MAX_IDEMPOTENCY_KEY_LENGTH);
    expect(post.requestBody.content["application/json"].schema.properties.message.maxLength).toBe(MAX_MESSAGE_LENGTH);
    const q = Object.fromEntries(spec.paths["/api/v1/messages"].get.parameters.map((p: { name: string }) => [p.name, p]));
    expect(Object.keys(q).sort()).toEqual(["from", "limit", "offset", "status", "to"]);
    expect(q.limit.schema.maximum).toBe(100);
  });

  it("champs d'un message", () => {
    expect([...spec.components.schemas.Message.required].sort()).toEqual(
      ["createdAt", "deliveredAt", "failureReason", "messageId", "sentAt", "status", "to", "updatedAt"],
    );
  });
});
