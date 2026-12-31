import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
const from = join(import.meta.dirname, "..", "..", "emails");
const to = join(import.meta.dirname, "..", "dist", "emails");
mkdirSync(to, { recursive: true });
let copied = 0;
for (const name of readdirSync(from)) {
  if (!name.endsWith(".html") && !name.endsWith(".txt")) continue;
  cpSync(join(from, name), join(to, name));
  copied += 1;
}
console.log("copied", copied, "email files to dist/emails");
