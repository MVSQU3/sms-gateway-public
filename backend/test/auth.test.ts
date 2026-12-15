import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

type AuthModule = {
  generateApiKey(): string;
  hashApiKey(key: string): string;
};

async function auth(): Promise<AuthModule> {
  return (await import("../src/auth.js")) as AuthModule;
}

describe("generateApiKey", () => {
  it("produit une clé préfixée par smsgw_", async () => {
    const { generateApiKey } = await auth();
    expect(generateApiKey().startsWith("smsgw_")).toBe(true);
  });

  it("encode au moins 32 octets aléatoires (au moins 43 caractères après le préfixe)", async () => {
    const { generateApiKey } = await auth();
    const body = generateApiKey().slice("smsgw_".length);
    expect(body).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(body.length).toBeGreaterThanOrEqual(43);
  });

  it("deux appels donnent deux clés différentes", async () => {
    const { generateApiKey } = await auth();
    const keys = new Set(Array.from({ length: 50 }, () => generateApiKey()));
    expect(keys.size).toBe(50);
  });
});

describe("hashApiKey", () => {
  it("renvoie un SHA-256 hexadécimal de 64 caractères", async () => {
    const { hashApiKey } = await auth();
    expect(hashApiKey("smsgw_exemple")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("est déterministe", async () => {
    const { hashApiKey } = await auth();
    expect(hashApiKey("abc")).toBe(hashApiKey("abc"));
  });

  it("donne des empreintes différentes pour des clés différentes", async () => {
    const { hashApiKey } = await auth();
    expect(hashApiKey("abc")).not.toBe(hashApiKey("abd"));
  });

  it("correspond à la valeur SHA-256 connue de « abc »", async () => {
    const { hashApiKey } = await auth();
    expect(hashApiKey("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("ne contient pas la clé en clair", async () => {
    const { generateApiKey, hashApiKey } = await auth();
    const key = generateApiKey();
    expect(hashApiKey(key)).not.toContain(key);
  });
});

describe("aucune clé API dans le dépôt", () => {
  it("aucun fichier suivi ne contient de chaîne ressemblant à une vraie clé smsgw_", () => {
    const root = path.resolve(process.cwd(), "..");
    const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
      .split("\0")
      .filter((f) => f && !/(^|\/)package-lock\.json$/.test(f) && !/\.(png|jpg|jpeg|webp|jar|apk|ico|keystore)$/i.test(f));
    expect(files.length).toBeGreaterThan(0);
    const re = /smsgw_[A-Za-z0-9_-]{40,}/;
    const offenders: string[] = [];
    for (const f of files) {
      let content: string;
      try {
        content = readFileSync(path.join(root, f), "utf8");
      } catch {
        continue;
      }
      if (re.test(content)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });
});
