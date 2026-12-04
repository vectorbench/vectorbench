// The review sheet for a folder of drawings: manifest.json (what
// `npm run arena -- import` reads) and index.html, to look them over.
// scripts/generate.mjs and scripts/harness.mjs both end by writing it, and
// the npm package carries it, so `vectorbench draw` leaves the same sheet.

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Rebuilds manifest.json and index.html in `out` from what's on disk there. Returns how many drawings it found. */
export async function writeSheet({ out, models, prompts }) {
  const svgPath = (prompt, model) => join(out, prompt.id, `${model.id}.svg`);
  const readLog = async (prompt, model) => {
    try {
      return JSON.parse(await readFile(join(out, 'log', prompt.id, `${model.id}.json`), 'utf8'));
    } catch {
      return null;
    }
  };
  const entries = [];
  const sections = [];
  for (const prompt of prompts) {
    const cells = [];
    for (const model of models) {
      const log = await readLog(prompt, model);
      if (!log) continue;
      if (log.outcome === 'drawn' && existsSync(svgPath(prompt, model))) {
        // The setting this drawing was asked at, which can differ from the model's setting now.
        entries.push({ prompt: prompt.id, model: model.id, file: `${prompt.id}/${model.id}.svg`, effort: log.effort ?? null });
        cells.push(`<figure><img src="${prompt.id}/${model.id}.svg" alt="" loading="lazy"><figcaption>${escape(model.name)}</figcaption></figure>`);
      } else {
        cells.push(`<figure><p>${escape(log.outcome)}: ${escape(log.problem ?? 'no drawing')}</p><figcaption>${escape(model.name)}</figcaption></figure>`);
      }
    }
    if (cells.length) sections.push(`<h2>${escape(prompt.text)}</h2>\n<div class="row">${cells.join('')}</div>`);
  }

  const used = new Set(entries.map((e) => e.model));
  const drawn = new Set(entries.map((e) => e.prompt));
  await mkdir(out, { recursive: true });
  await writeFile(
    join(out, 'manifest.json'),
    JSON.stringify(
      {
        models: models.filter((m) => used.has(m.id)).map(({ id, name, provider }) => ({ id, name, provider })),
        prompts: prompts.filter((p) => drawn.has(p.id)),
        entries,
      },
      null,
      2,
    ) + '\n',
  );
  await writeFile(
    join(out, 'index.html'),
    `<!doctype html>
<meta charset="utf-8">
<title>VectorBench drawings</title>
<style>
  body { margin: 32px; background: #000; color: #eef2fa; font: 15px/1.4 system-ui, sans-serif; }
  h1 { font-weight: 300; }
  h2 { margin: 40px 0 12px; font-size: 18px; font-weight: 500; }
  .row { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }
  figure { margin: 0; }
  img, figure p { display: block; width: 100%; aspect-ratio: 1; margin: 0; background: #fff; object-fit: contain; }
  figure p { display: grid; place-items: center; padding: 16px; box-sizing: border-box; background: #1a1f2b; color: #ffb4a2; text-align: center; }
  figcaption { padding: 6px 0; color: #8c95a8; }
</style>
<h1>${entries.length} drawings to look over before importing</h1>
${sections.join('\n')}
`,
  );
  return entries.length;
}
