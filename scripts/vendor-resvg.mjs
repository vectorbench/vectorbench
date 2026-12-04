// Regenerates worker/vendor/resvg-wasm.js from the installed @resvg/resvg-wasm:
// the package's JavaScript glue wrapped in createResvg(), so the Worker can
// start a fresh WebAssembly instance after resvg panics (worker/share.js).
//
//   node scripts/vendor-resvg.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(`${ROOT}node_modules/@resvg/resvg-wasm/package.json`, 'utf8'));
const source = readFileSync(`${ROOT}node_modules/@resvg/resvg-wasm/index.mjs`, 'utf8');
const at = source.lastIndexOf('export {');
const tail = source.slice(at);
if (!/Resvg2 as Resvg/.test(tail) || !/initWasm/.test(tail)) throw new Error("The package's exports changed; look at index.mjs before regenerating.");
const body = source
  .slice(0, at)
  .split('\n')
  .map((line) => (line ? `  ${line}` : line))
  .join('\n');

writeFileSync(
  `${ROOT}worker/vendor/resvg-wasm.js`,
  `// The JavaScript glue of @resvg/resvg-wasm ${pkg.version} (node_modules/@resvg/resvg-wasm/index.mjs),
// wrapped in a function so every call gets its own WebAssembly instance.
// Licensed ${pkg.license}, like the package: https://github.com/yisibl/resvg-js
//
// Why: the package keeps one instance per module and lets initWasm() run
// once. A panic in resvg ("RuntimeError: unreachable") leaves that instance's
// memory behind, so after a few of them every drawing fails in that isolate
// ("recursive use of an object …"). worker/share.js starts a fresh instance
// after a crash. Regenerate with \`node scripts/vendor-resvg.mjs\` after
// upgrading the package.

export function createResvg() {
${body}
  return { Resvg: Resvg2, initWasm };
}
`,
);
console.log(`worker/vendor/resvg-wasm.js from @resvg/resvg-wasm ${pkg.version}`);
