import { describe, expect, it, vi } from "vitest";
import { createPool } from "../src/db.js";

const URL = "postgres://u:p@localhost:5432/smsgw";

describe("erreur d'une connexion inactive du pool", () => {
  it("n'arrête pas le processus : l'erreur est transmise au rappel", async () => {
    const onError = vi.fn();
    const pool = createPool(URL, onError);
    const err = Object.assign(new Error("terminating connection"), { code: "57P01" });
    expect(() => pool.emit("error", err)).not.toThrow();
    expect(onError).toHaveBeenCalledWith(err);
    await pool.end();
  });

  it("sans rappel fourni, l'erreur est quand même absorbée", async () => {
    const pool = createPool(URL);
    expect(() => pool.emit("error", new Error("coupure"))).not.toThrow();
    await pool.end();
  });
});
