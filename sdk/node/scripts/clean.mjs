import { fileURLToPath, URL } from "node:url";
import { rmSync } from "node:fs";
rmSync(fileURLToPath(new URL("../dist", import.meta.url)), { recursive: true, force: true });
