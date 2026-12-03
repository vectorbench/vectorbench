// The site's own acceptance check (worker/svg.js, copied into the image as
// svg.js when it is built), so a model in the sandbox gets the verdict the
// site would give.
//
//   node check.mjs IN.svg CLEANED.svg   prints { ok, message, kb, limit }

import { readFileSync, writeFileSync } from 'node:fs';
import { MAX_SVG_BYTES, cleanSvg } from './svg.js';

const [source, cleaned] = process.argv.slice(2);
const limit = MAX_SVG_BYTES / 1024;
try {
  const { svg, bytes } = cleanSvg(readFileSync(source, 'utf8'));
  writeFileSync(cleaned, svg);
  console.log(JSON.stringify({ ok: true, kb: Math.ceil(bytes / 1024), limit }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, message: error.message, limit }));
}
