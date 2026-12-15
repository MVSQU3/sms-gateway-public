import { describe, expect, it } from "vitest";
import { assertSafeTestDatabaseUrl } from "./helpers/db.js";

describe("garde-fou de la base de test", () => {
  it("accepte une base dont le nom se termine par _test", () => {
    const url = "postgres://u:p@localhost:5432/smsgw_test";
    expect(assertSafeTestDatabaseUrl(url, "postgres://u:p@localhost:5432/smsgw")).toBe(url);
  });

  it("refuse une URL absente", () => {
    expect(() => assertSafeTestDatabaseUrl(undefined)).toThrow(/absente/);
  });

  it("refuse une URL identique à DATABASE_URL", () => {
    const url = "postgres://u:p@localhost:5432/smsgw_test";
    expect(() => assertSafeTestDatabaseUrl(url, url)).toThrow(/identique/);
  });

  it("refuse une base dont le nom ne se termine pas par _test", () => {
    expect(() => assertSafeTestDatabaseUrl("postgres://u:p@localhost:5432/smsgw")).toThrow(/_test/);
  });

  it("refuse une URL invalide", () => {
    expect(() => assertSafeTestDatabaseUrl("pas une url")).toThrow(/valide/);
  });
});
