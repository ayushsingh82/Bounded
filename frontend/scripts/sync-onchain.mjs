// Copies the vault transaction code from ../off-chain so the browser builds
// exactly the same transactions as the owner CLI. The copies are committed, so
// the web app builds on its own (e.g. on Vercel). Re-run after changing them:
//
//   npm run sync-onchain
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const from = resolve(here, "../../off-chain/src");
const to = resolve(here, "../lib/onchain");
const note = "// COPIED from off-chain/src by scripts/sync-onchain.mjs. Do not edit here.\n";

mkdirSync(to, { recursive: true });
for (const file of ["vault.ts", "merkle.ts", "chain.ts", "blueprint.generated.ts"]) {
  const code = readFileSync(resolve(from, file), "utf-8").replace(/(from "\.\/[\w.]+)\.js"/g, '$1"');
  writeFileSync(resolve(to, file), note + code);
}
