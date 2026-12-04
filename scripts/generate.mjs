// Runs every prompt in bench.config.mjs through every model in it and keeps
// what each one draws. The rule the leaderboard rests on: a model gets one
// go at a prompt, and its first answer is the one that's kept.
//
//   npm run generate                         everything that hasn't been asked yet
//   npm run generate -- --model vela-2       one model (id from bench.config.mjs)
//   npm run generate -- --prompt lighthouse  one prompt
//   npm run generate -- --dry-run            show what would be asked, ask nothing
//   npm run generate -- --sheet              only rebuild the manifest and review sheet
//   npm run generate -- --force              ask again even where there is an answer
//                                            (breaks the first-answer rule; say why in the commit)
//   npm run generate -- --out <dir>          write somewhere other than drawings/ (trial runs)
//   npm run generate -- --api                ask Anthropic models on paid API credits; by default
//                                            they go through Claude Code on the Claude subscription
//   npm run generate -- --paid               also ask models on paid API credits; without it only
//                                            the Claude plan route runs (our own rule since 19 Nov 2026:
//                                            we draw on the plans only; --paid bills your own key)
//
// Keys come from the environment or a .env file (see .env.example). Models
// whose key is missing are skipped.
//
// What it writes, under drawings/:
//   <prompt>/<model>.svg        the drawing, if the answer was a usable SVG
//   log/<prompt>/<model>.json   the full record: what was sent, what came back, which
//                               route and address served it, the provider's response
//                               id, when, and how it ended
//   manifest.json               for `npm run arena -- import drawings [--remote]`
//   index.html                  every drawing side by side, to look over before importing
//
// A request that fails (network, rate limit, bad key) isn't an answer and is
// asked again next run. An answer that is refused, cut off or not a drawable
// SVG is final: it's logged, the model has no drawing for that prompt.

import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instruction, maxOutputTokens, models, prompts } from '../bench.config.mjs';
import { cleanSvg } from '../worker/svg.js';
import { ProviderError, providers, routeFor, timing } from './providers.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CONCURRENCY = 3; // per provider
// A plain (not streamed, not background) request may take this long. Our
// runs can wait: Grok at xhigh on the fuller request has needed longer than
// 5 minutes, and a request cut short isn't an answer, so it would only be
// asked again.
timing.requestMs = 30 * 60 * 1000;

try {
  process.loadEnvFile(join(ROOT, '.env'));
} catch {}

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);

// --out <dir> writes somewhere other than drawings/ (trial runs, tests).
const OUT = resolve(option('out') ?? join(ROOT, 'drawings'));
const onlyModel = option('model');
const onlyPrompt = option('prompt');
if (onlyModel && !models.some((m) => m.id === onlyModel)) fail(`There is no model "${onlyModel}" in bench.config.mjs.`);
if (onlyPrompt && !prompts.some((p) => p.id === onlyPrompt)) fail(`There is no prompt "${onlyPrompt}" in bench.config.mjs.`);
// Anthropic models run on the Claude subscription (Claude Code headless), not
// purchased API credits, unless --api says otherwise. The request is the same.
const adapterOf = (model) => (model.via === 'anthropic' && !flag('api') ? 'claude-code' : model.via);
// Where a model's request goes: its entry in ROUTES (scripts/providers.mjs) if it has one, else its adapter.
const routeOf = (model) => routeFor(model, adapterOf(model));
for (const m of models) if (!providers[m.via]) fail(`Model ${m.id} uses "${m.via}", which scripts/providers.mjs doesn't have.`);

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** A path as you'd type it from the repo root. */
const shown = (path) => (relative(ROOT, path).startsWith('..') ? path : relative(ROOT, path) || '.');
const logPath = (prompt, model) => join(OUT, 'log', prompt.id, `${model.id}.json`);
const svgPath = (prompt, model) => join(OUT, prompt.id, `${model.id}.svg`);

async function readLog(prompt, model) {
  try {
    return JSON.parse(await readFile(logPath(prompt, model), 'utf8'));
  } catch {
    return null;
  }
}

/** Chromium, if it's around: the only sure test that an SVG actually draws. */
async function openRenderer() {
  try {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome' });
    const page = await browser.newPage();
    return {
      async draws(svg) {
        return page.evaluate(async (source) => {
          const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }));
          const image = new Image();
          image.src = url;
          try {
            await image.decode();
            return true;
          } catch {
            return false;
          } finally {
            URL.revokeObjectURL(url);
          }
        }, svg);
      },
      close: () => browser.close(),
    };
  } catch {
    console.warn('Chrome not found (set CHROME_PATH): drawings are checked for safety but not test-rendered.\n');
    return { draws: async () => true, close: async () => {} };
  }
}

/** Asks one model for one drawing and writes the record. Returns the outcome. */
async function ask(prompt, model, renderer) {
  const request = instruction(prompt.text);
  const askedAt = new Date().toISOString();
  const cap = Math.min(maxOutputTokens, model.maxOutputTokens ?? maxOutputTokens);
  const route = routeOf(model);
  const answer = await route.generate({ text: request, maxOutputTokens: cap, effort: model.effort });

  let outcome = answer.ended; // 'complete' | 'refused' | 'truncated'
  let svg = null;
  let problem = null;
  if (outcome === 'complete') {
    try {
      svg = cleanSvg(answer.text).svg;
      if (!(await renderer.draws(svg))) {
        svg = null;
        problem = 'The SVG is malformed and does not render.';
      }
    } catch (error) {
      problem = error.message;
    }
    outcome = svg ? 'drawn' : 'invalid';
  }

  await mkdir(join(OUT, 'log', prompt.id), { recursive: true });
  await writeFile(
    logPath(prompt, model),
    JSON.stringify(
      {
        prompt: prompt.id,
        model: model.id,
        via: adapterOf(model),
        // Who served it and at what address, so a drawing can be traced to its route.
        route: route.via,
        baseUrl: route.url,
        apiModel: route.model,
        effort: model.effort ?? null,
        maxOutputTokens: cap,
        servedModel: answer.servedModel,
        responseId: answer.id,
        askedAt,
        request,
        outcome,
        problem,
        usage: answer.usage,
        answer: answer.text,
      },
      null,
      2,
    ) + '\n',
  );
  if (svg) {
    await mkdir(join(OUT, prompt.id), { recursive: true });
    await writeFile(svgPath(prompt, model), svg + '\n');
  }
  return outcome;
}

/** Runs `tasks` with at most `limit` in flight. */
async function pool(tasks, limit) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      while (next < tasks.length) await tasks[next++]();
    }),
  );
}

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Rebuilds manifest.json and the review sheet from what's on disk. */
async function writeIndex() {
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
  await mkdir(OUT, { recursive: true });
  await writeFile(
    join(OUT, 'manifest.json'),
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
    join(OUT, 'index.html'),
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

/* Run --------------------------------------------------------------------- */

const wanted = [];
const skippedForKey = new Set();
for (const model of models) {
  if (onlyModel && model.id !== onlyModel) continue;
  // Owner's rule, 19 Nov 2026: drawings are made on the plans only.
  if (adapterOf(model) !== 'claude-code' && !flag('paid')) {
    skippedForKey.add(`Skipping ${model.name}: it would run on paid API credits. --paid allows that, billed to your own key.`);
    continue;
  }
  for (const prompt of prompts) {
    if (onlyPrompt && prompt.id !== onlyPrompt) continue;
    if (!flag('force') && (await readLog(prompt, model))) continue;
    if (!routeOf(model).ready()) {
      skippedForKey.add(`Skipping ${model.name}: ${routeOf(model).key} is not set.`);
      continue;
    }
    wanted.push({ prompt, model });
  }
}

if (flag('sheet')) {
  console.log(`Rebuilt the manifest and review sheet for ${await writeIndex()} drawings.`);
  process.exit(0);
}

for (const line of skippedForKey) console.log(line);
if (!wanted.length) {
  console.log('Nothing to ask: every model with a key has answered every prompt.');
  console.log(`${shown(OUT)}/ holds ${await writeIndex()} drawings.`);
  process.exit(0);
}

const byModel = new Map();
for (const { model } of wanted) byModel.set(model.name, (byModel.get(model.name) ?? 0) + 1);
console.log(`${wanted.length} drawings to ask for:`);
for (const [name, n] of byModel) console.log(`  ${String(n).padStart(3)}  ${name}`);
if (flag('dry-run')) {
  console.log(`\nEach request reads:\n\n${instruction(prompts[0].text)}\n`);
  process.exit(0);
}

const renderer = await openRenderer();
const tally = { drawn: 0, invalid: 0, refused: 0, truncated: 0, failed: 0 };
const queues = new Map();
const down = new Set(); // providers that turned us away outright
for (const job of wanted) {
  const via = routeOf(job.model).via;
  if (!queues.has(via)) queues.set(via, []);
  queues.get(via).push(async () => {
    const label = `${job.model.name.padEnd(24)} ${job.prompt.id}`;
    if (down.has(via)) {
      tally.failed += 1;
      return;
    }
    try {
      const outcome = await ask(job.prompt, job.model, renderer);
      tally[outcome] += 1;
      console.log(`${outcome === 'drawn' ? '✓' : '✗'} ${label}${outcome === 'drawn' ? '' : `  ${outcome}`}`);
    } catch (error) {
      tally.failed += 1;
      const why = error instanceof ProviderError ? error.message : (error.stack ?? String(error));
      console.log(`! ${label}  not answered: ${why}`);
      if (error.fatal && !down.has(via)) {
        down.add(via);
        console.log(`  Stopping everything sent through ${via} until that's fixed.`);
      }
    }
  });
}
await Promise.all([...queues.values()].map((tasks) => pool(tasks, CONCURRENCY)));
await renderer.close();

const total = await writeIndex();
console.log(`\n${tally.drawn} drawn, ${tally.invalid} not usable, ${tally.refused} refused, ${tally.truncated} cut off, ${tally.failed} not answered (will be asked again).`);
const where = shown(OUT);
console.log(`${where}/ now holds ${total} drawings. Look them over in ${where}/index.html, then:`);
console.log(`  npm run arena -- import ${where} --remote`);
