import { fileURLToPath, URL } from "node:url";
// Le package est "type": "module" ; la copie CommonJS a besoin de son propre marqueur.
import { writeFileSync } from "node:fs";
writeFileSync(fileURLToPath(new URL("../dist/cjs/package.json", import.meta.url)), '{"type":"commonjs"}\n');
