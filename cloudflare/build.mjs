// Builds cloudflare/worker.js from cloudflare/worker-source.js and index.html.
// Run from the repo folder: node cloudflare/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const page = readFileSync(join(here, "..", "index.html"), "utf8");
const source = readFileSync(join(here, "worker-source.js"), "utf8");

const marker = 'const PAGE = "__PAGE_HTML__";';
if (source.split(marker).length !== 2) throw new Error("worker-source.js must contain the PAGE line exactly once");

// JSON.stringify makes a safe JavaScript string. The extra replacements keep
// line and paragraph separators from breaking older JavaScript parsers.
const LS = String.fromCharCode(0x2028), PS = String.fromCharCode(0x2029);
const literal = JSON.stringify(page).split(LS).join("\\u2028").split(PS).join("\\u2029");
const out = source
  .replace("// This is the source. Don't paste this file into Cloudflare: paste cloudflare/worker.js,\n// which build.mjs makes by putting index.html into the PAGE line below.\n",
           "// Built by cloudflare/build.mjs from index.html. Paste this whole file into the Cloudflare editor.\n")
  .replace(marker, () => "const PAGE = " + literal + ";");
writeFileSync(join(here, "worker.js"), out);
console.log("Wrote cloudflare/worker.js (" + Math.round(out.length / 1024) + " KB)");
