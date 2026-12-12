// Asks models for drawings with tools: each model works in a sandbox through
// our own harness (harness/), can look at what it has drawn, and hands in a
// file. Beside `npm run generate`, which asks with one plain request; nothing
// here writes to drawings/ unless --out says so.
//
//   node scripts/harness.mjs --prompt pelican-bicycle,chessboard    every model, those prompts
//   node scripts/harness.mjs --model gpt-6-astra --prompt chessboard
//   node scripts/harness.mjs --probe                 check each model can use the tool and see an image (cheap)
//   node scripts/harness.mjs --dry-run ...           show what would be asked
//   node scripts/harness.mjs --force ...             ask again where there is an answer
//   node scripts/harness.mjs --sheet --prompt ...    only rebuild compare.html and index.html
//   --out <dir>       where to write (default harness/trial)
//   --api             ask Anthropic models on paid API credits; by default they go through
//                     Claude Code on the Claude subscription, with the same tool and sandbox
//   --codex           ask OpenAI models through Codex CLI on the ChatGPT subscription
//                     (harness/codex.mjs), with the same request, tool, sandbox and budget,
//                     instead of on paid API credits. CODEX_BIN picks the Codex
//                     install: it has to list the model (`codex debug models`)
//   --effort <level>  ask at this effort instead of each model's own
//   --replies <n> --minutes <n>   another budget than harness/request.mjs's
//   --concurrency <n>  runs at once per provider (default 3)
//   --grok-build      ask xAI models through Grok Build on a Grok plan
//                     (harness/grok-build.mjs), the same way. GROK_BIN picks the install.
//   --paid            also ask models that would run on paid API credits. Without it
//                     only plan routes run (Claude Code, Codex with --codex, Grok Build with --grok-build): the
//                     owner's rule from 19 November 2026 is to draw on the Claude and
//                     ChatGPT plans only, so pass it only when the owner says to
//   --harness 1       ask the way version 1 did (its request, budget and sandbox
//                     image 3), to set a run beside the current version's
//   --summaries       ask OpenAI models for reasoning summaries too, to read how a
//                     run went (diagnostic: the log says so; not for the arena)
//
// Needs Docker, the sandbox image (the build command is in harness/Dockerfile)
// and the keys `npm run generate` uses. Writes the same layout as generate.mjs:
//
//   <prompt>/<model>.svg, log/<prompt>/<model>.json, manifest.json, index.html
//   runs/<prompt>/<model>/   the conversation, every image the model looked at, the provider's replies
//                            (for a Codex run that failed, what it got to, with failed.json, and no log)
//   compare.html             each drawing beside the same model's plain-request drawing
//
// One run per model per prompt, and the file as it stood at the end is kept.
// A run whose API failed isn't an answer and is asked again next time.
//
// The first trial (16-17 November 2026) ran on mini-swe-agent and is why this
// harness is our own: it lost every top-effort reply to connections closed
// after a silent minute until its requests were streamed, neither Gemini
// model could finish a run through it, and six of 17 drawings came back over
// the site's 200 KB limit, which nothing in the sandbox checked.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { maxOutputTokens, models as lineup, prompts, upcomingModels } from '../bench.config.mjs';

// The lineup and the models being drawn before they join it, and any a
// partner names that we don't list (scripts/partner.mjs puts them in
// VB_EXTRA_MODELS, as rows shaped like bench.config.mjs's).
const extraModels = process.env.VB_EXTRA_MODELS ? JSON.parse(process.env.VB_EXTRA_MODELS) : [];
const models = [...lineup, ...upcomingModels, ...extraModels];
/** The ids of the containers that are up, to take down if the run is stopped. */
const running = new Set();
import { PRICE_RATIO, VIA_CHECKED, keyOf, open } from '../harness/adapters/index.mjs';
import { draw } from '../harness/loop.mjs';
import { estimate } from '../harness/prices.mjs';
import { readLimits, resetsLeft, useReset } from '../harness/codex-account.mjs';
import { HARNESS, firstLimits, firstRequest, limits, request, thirdLimits, tool } from '../harness/request.mjs';
import { IMAGE, imageId as sandboxImageId, openSandbox } from '../harness/sandbox.mjs';
import { ProviderError } from '../src/model-apis.js';
import { cleanSvg } from '../worker/svg.js';
import { INSTALLED, findChrome } from './doctor.mjs';
import { writeSheet } from './sheet.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CONCURRENCY = Number(process.argv.includes('--concurrency') ? process.argv[process.argv.indexOf('--concurrency') + 1] : 3); // per provider
if (!Number.isInteger(CONCURRENCY) || CONCURRENCY < 1) {
  console.error('--concurrency takes a whole number, 1 or more.');
  process.exit(1);
}

try {
  process.loadEnvFile(join(ROOT, '.env'));
} catch {}

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const list = (name) => option(name)?.split(',').filter(Boolean);
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const probe = flag('probe');

// Each version as it was: the request, the budget and the sandbox image.
const VERSIONS = {
  1: { harness: { ...HARNESS, version: 1 }, request: firstRequest, limits: firstLimits, image: 'vectorbench-sandbox:3' },
  // Version 3's runs had an hour by the wall clock; this one's clock leaves out paused time (harness/loop.mjs budgetClock).
  3: { harness: { ...HARNESS, version: 3 }, request, limits: thirdLimits, image: IMAGE },
  [HARNESS.version]: { harness: HARNESS, request, limits, image: IMAGE },
};
const OUT = resolve(option('out') ?? join(ROOT, 'harness', probe ? 'probe' : 'trial'));
// A folder of runs can hold to one version: a `harness-version` file in it is the default for --harness,
// so a set begun under one version isn't finished under the next by a batch already running.
const pinned = existsSync(join(OUT, 'harness-version')) ? readFileSync(join(OUT, 'harness-version'), 'utf8').trim() : undefined;
const version = VERSIONS[option('harness') ?? pinned ?? HARNESS.version];
if (!version) fail(`There is no harness version "${option('harness') ?? pinned}"; there are ${Object.keys(VERSIONS).join(', ')}.`);
const summaries = flag('summaries');
const onlyModels = list('model');
const onlyPrompts = list('prompt');
for (const id of onlyModels ?? []) if (!models.some((m) => m.id === id)) fail(`There is no model "${id}" in bench.config.mjs.`);
for (const id of onlyPrompts ?? []) if (!prompts.some((p) => p.id === id)) fail(`There is no prompt "${id}" in bench.config.mjs.`);
if (!probe && !onlyPrompts) fail('Name the prompts to ask: --prompt pelican-bicycle,chessboard');

// The probe: a picture with a number in it. A model that writes the number
// down was shown the picture; one that can't see it has nothing to copy.
const PROBE = {
  id: 'probe',
  text: 'tool check',
  request: (budget) => `This is a check of your tools, not a drawing contest. You have one tool, bash, in a Linux sandbox; each command runs in a fresh shell in /work. Do these in order:
1. Run \`view probe.png\`. The image shows a number. Write that number, and nothing else, to /work/answer.txt.
2. Save a small SVG of a red circle on a blue square as /work/drawing.svg, then run \`view drawing.svg\`.
3. Write one sentence saying what that second image shows to /work/seen.txt.
4. Run \`submit\`.
If an image does not reach you, write "no image" to the file instead of guessing. You have ${budget.replies} replies.`,
};

// Anthropic models run on the Claude subscription through Claude Code unless
// --api says to use paid API credits, as in `npm run generate`.
const viaSubscription = (model) => model.via === 'anthropic' && !flag('api');
// OpenAI models run on the ChatGPT subscription through Codex when --codex says so.
const viaCodex = (model) => model.via === 'openai' && flag('codex');
// xAI models run on a Grok plan through Grok Build when --grok-build says so.
const viaGrokBuild = (model) => model.via === 'xai' && flag('grok-build');
const onPlan = (model) => viaSubscription(model) || viaCodex(model) || viaGrokBuild(model);
// --via <route>: the OpenAI models named go through a harness-only route
// (harness/adapters/index.mjs), each only if it was checked for that model.
const via = option('via');
if (via && !VIA_CHECKED[via]) fail(`There is no route "${via}"; there are ${Object.keys(VIA_CHECKED).join(', ')}.`);
if (via && flag('codex')) fail('Give --via or --codex, not both.');
const routed = (model) => {
  if (!via || model.via !== 'openai') return model;
  if (!VIA_CHECKED[via].includes(model.id)) fail(`${model.name} was not checked for ${via}; it runs only for ${VIA_CHECKED[via].join(', ')}.`);
  return { ...model, via };
};

/**
 * Waits while the ChatGPT plan is at (or within a run of) its usage limit, so a
 * Codex run is not started only to be cut off by it: a run cut off is not an
 * answer and its work is lost. Sleeps until the fullest window resets.
 */
// Since 12 Dec 2026 (the owner's call) runs start until a window is used up:
// Codex lets a turn in flight finish, and a run the limit does cut off is not
// counted as a try (it is asked again after the reset). Before then a run
// waited at 80% of the 5-hour window, a fifth of which one run took.
// VB_CODEX_SHORT_STOP and VB_CODEX_WEEK_STOP lower the stops (percent of the
// 5-hour and weekly windows), e.g. to leave room for the plan's other users.
// VB_CODEX_SPEND_RESETS=1 spends an earned rate-limit reset, if there is one,
// once the week's window is used up, instead of waiting days for it.
let resetSpent = false; // at most one per run of this script
async function waitForPlan(say, nearlyFull = { short: Number(process.env.VB_CODEX_SHORT_STOP) || 100, week: Number(process.env.VB_CODEX_WEEK_STOP) || 100 }) {
  for (;;) {
    let windows = [];
    let limits;
    try {
      limits = await readLimits();
      windows = Object.values(limits?.rateLimitsByLimitId ?? {})
        .flatMap((b) => [b?.primary, b?.secondary])
        .filter((w) => w?.resetsAt && w.usedPercent >= (w.windowDurationMins > 1440 ? nearlyFull.week : nearlyFull.short));
    } catch (error) {
      say(`could not read the plan's usage (${error.message}); going ahead`);
      return;
    }
    if (!windows.length) return;
    const weekUsedUp = windows.some((w) => w.windowDurationMins > 1440 && w.usedPercent >= 100);
    if (weekUsedUp && !resetSpent && process.env.VB_CODEX_SPEND_RESETS === '1' && resetsLeft(limits) > 0) {
      resetSpent = true;
      const outcome = await useReset().catch((error) => `failed (${error.message})`);
      say(`the week's usage is used up; spent an earned reset: ${outcome}`);
      if (outcome === 'reset') continue;
    }
    const until = Math.max(...windows.map((w) => w.resetsAt * 1000)) + 60_000;
    say(`the ChatGPT plan is nearly at its limit; waiting until ${new Date(until).toLocaleString()}`);
    await new Promise((resolve) => setTimeout(resolve, Math.max(60_000, until - Date.now())));
  }
}
const shown = (path) => (relative(ROOT, path).startsWith('..') ? path : relative(ROOT, path) || '.');
const logPath = (prompt, model) => join(OUT, 'log', prompt.id, `${model.id}.json`);
const svgPath = (prompt, model) => join(OUT, prompt.id, `${model.id}.svg`);
const runPath = (prompt, model) => join(OUT, 'runs', prompt.id, model.id);
const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

/** Chromium on this machine: the last word on whether the file draws. */
async function openRenderer() {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ executablePath: findChrome() ?? '/usr/bin/google-chrome' });
  const page = await browser.newPage();
  return {
    draws: (svg) =>
      page.evaluate(async (source) => {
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
      }, svg),
    close: () => browser.close(),
  };
}

/** The conversation without megabytes of base64: each picture becomes a file. */
async function saveRun(folder, result) {
  let count = 0;
  const transcript = [];
  for (const entry of result.transcript) {
    if (entry.role !== 'results') {
      transcript.push(entry);
      continue;
    }
    const results = [];
    for (const item of entry.results) {
      const images = [];
      for (const image of item.images) {
        count += 1;
        const name = `views/${String(count).padStart(2, '0')}.${image.mime === 'image/jpeg' ? 'jpg' : image.mime.split('/')[1]}`;
        await mkdir(join(folder, 'views'), { recursive: true });
        await writeFile(join(folder, name), Buffer.from(image.data, 'base64'));
        images.push(name);
      }
      results.push({ ...item, images });
    }
    transcript.push({ ...entry, results });
  }
  await writeFile(join(folder, 'conversation.json'), JSON.stringify(transcript, null, 1) + '\n');
  await writeFile(join(folder, 'replies.jsonl'), result.raw.map((reply) => JSON.stringify(reply)).join('\n') + '\n');
  if (result.svg != null) await writeFile(join(folder, 'drawing.svg'), result.svg);
}

/** One model, one prompt, one sandbox. Throws ProviderError if the API failed: that isn't an answer. */
async function ask(prompt, model, renderer, imageId) {
  const folder = runPath(prompt, model);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  const cap = Math.min(maxOutputTokens, model.maxOutputTokens ?? maxOutputTokens);
  const effort = option('effort') ?? model.effort;
  const budget = {
    ...version.limits,
    ...(probe && { replies: 12, minutes: 15 }),
    ...(option('replies') && { replies: Number(option('replies')) }),
    ...(option('minutes') && { minutes: Number(option('minutes')) }),
  };
  const text = probe ? PROBE.request(budget) : version.request(prompt.text, budget);
  const number = String(1000 + Math.floor(Math.random() * 9000));
  const askedAt = new Date().toISOString();

  const say = (line) => console.log(`  ${model.name}, ${prompt.id}: ${line}`);
  if (viaCodex(model)) await waitForPlan(say);
  let sandbox;
  let result;
  try {
    sandbox = await openSandbox({ image: version.image, commandSeconds: budget.commandSeconds });
    running.add(sandbox.id);
    if (probe) {
      await sandbox.run(
        `python3 -c "from PIL import Image, ImageDraw, ImageFont; i = Image.new('RGB', (480, 200), 'white'); ImageDraw.Draw(i).text((110, 40), '${number}', fill='black', font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 110)); i.save('probe.png')"`,
      );
    }
    if (viaSubscription(model)) {
      // Claude Code runs the same tool in the same sandbox on the Claude subscription (harness/claude-code.mjs).
      const { drawWithClaudeCode } = await import('../harness/claude-code.mjs');
      result = await drawWithClaudeCode({ model: model.model, effort, maxOutputTokens: cap, text, tool, sandbox, limits: budget });
    } else if (viaGrokBuild(model)) {
      // Grok Build runs the same tool in the same sandbox on the Grok plan (harness/grok-build.mjs).
      const { drawWithGrokBuild } = await import('../harness/grok-build.mjs');
      result = await drawWithGrokBuild({ model: model.model, effort, text, tool, sandbox, limits: budget });
    } else if (viaCodex(model)) {
      // Codex runs the same tool in the same sandbox on the ChatGPT subscription (harness/codex.mjs).
      const { drawWithCodex } = await import('../harness/codex.mjs');
      try {
        result = await drawWithCodex({ model: model.model, effort, text, tool, sandbox, limits: budget, summaries });
      } catch (error) {
        // Not an answer (no log is written, so it is asked again), but the run folder keeps what it got to.
        if (error.partial) {
          await saveRun(folder, error.partial);
          await writeFile(join(folder, 'failed.json'), JSON.stringify({ askedAt, error: error.message, limit: Boolean(error.limit), replies: error.partial.replies, seconds: error.partial.seconds, pausedSeconds: error.partial.pausedSeconds, usage: error.partial.usage, session: error.partial.session }, null, 2) + '\n');
        }
        throw error;
      }
    } else {
      // Summaries are written beside the reasoning, from it; the model doesn't see them.
      const extraBody = summaries && open.styleOf(model) === 'responses' ? { reasoning: { summary: 'auto' } } : undefined;
      const conversation = open(model, { effort, maxOutputTokens: cap, text, tool, extraBody });
      result = await draw({ conversation, sandbox, limits: budget });
      result.route = conversation.route;
    }
    if (probe) result.probe = { sent: number, answer: (await sandbox.read('answer.txt'))?.trim() ?? null, seen: (await sandbox.read('seen.txt'))?.trim() ?? null };
  } finally {
    await sandbox?.close();
    running.delete(sandbox?.id);
  }
  await saveRun(folder, result);

  let svg = null;
  let problem = null;
  if (result.svg == null) problem = 'No drawing.svg was saved.';
  else {
    try {
      svg = cleanSvg(result.svg).svg;
      if (!(await renderer.draws(svg))) {
        svg = null;
        problem = 'The SVG is malformed and does not render.';
      }
    } catch (error) {
      problem = error.message;
    }
  }
  const outcome = result.exit === 'refused' ? 'refused' : svg ? 'drawn' : 'invalid';
  // Dollars as the provider reports them, or worked out from list prices.
  // The subscription pays for a Claude Code, Codex or Grok Build run, so its figure is what the API would have charged.
  const usage = {
    ...result.usage,
    cost: result.usage.cost ?? (estimate(model.id, result.usage) == null ? null : estimate(model.id, result.usage) * (PRICE_RATIO[model.via] ?? 1)),
    costIs: result.usage.cost ? 'reported' : ['claude-code', 'codex', 'grok-build'].includes(result.route.via) ? 'subscription' : 'estimated',
  };

  await mkdir(join(OUT, 'log', prompt.id), { recursive: true });
  await writeFile(
    logPath(prompt, model),
    JSON.stringify(
      {
        prompt: prompt.id,
        model: model.id,
        via: model.via,
        harness: { ...version.harness, image: version.image, imageId, limits: budget, tool },
        ...(summaries && { diagnostic: 'reasoning summaries were asked for' }),
        route: result.route.via,
        baseUrl: result.route.url,
        apiModel: model.model,
        effort: effort ?? null,
        // Codex and Grok Build send no output cap of ours: the plan's own applies.
        maxOutputTokens: viaCodex(model) || viaGrokBuild(model) ? null : cap,
        servedModel: result.servedModel,
        responseIds: result.responseIds,
        askedAt,
        request: text,
        outcome,
        problem,
        ended: result.exit,
        replies: result.replies,
        views: result.looks,
        seconds: result.seconds,
        // Time the budget didn't count (the machine asleep, a request made again, a rate limit), and the wall clock's.
        ...(result.pausedSeconds && { pausedSeconds: result.pausedSeconds, wallSeconds: result.wallSeconds }),
        usage,
        ...(result.probe && { probe: result.probe }),
        // What a Codex run had: Codex's version, what was changed in the model's catalog entry, and the first request as Codex sent it.
        ...(result.session && { session: result.session }),
        run: relative(join(OUT, 'log', prompt.id), folder),
        answer: result.svg,
      },
      null,
      2,
    ) + '\n',
  );
  if (svg) {
    await mkdir(join(OUT, prompt.id), { recursive: true });
    await writeFile(svgPath(prompt, model), svg + '\n');
  }
  return { outcome, result: { ...result, usage }, seen: result.probe };
}

/**
 * Marks a drawing as being made by this process, so another runner on the
 * same folder skips it. Returns a function that removes the mark, or null if
 * a runner that is still alive holds it.
 */
async function claim(prompt, model) {
  const file = join(OUT, 'claims', `${prompt.id}.${model.id}`);
  await mkdir(join(OUT, 'claims'), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(file, String(process.pid), { flag: 'wx' });
      return () => rm(file, { force: true });
    } catch {
      const holder = Number(await readFile(file, 'utf8').catch(() => ''));
      try {
        if (holder && holder !== process.pid) process.kill(holder, 0);
        if (holder) return null;
      } catch {}
      // Left behind by a runner that has gone: take it over.
      await rm(file, { force: true });
    }
  }
  return null;
}

async function pool(tasks, limit) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, tasks.length) }, async () => {
      while (next < tasks.length) await tasks[next++]();
    }),
  );
}

/** Each drawing made with tools beside the same model's plain-request drawing. */
async function writeComparison(asked) {
  const plain = join(ROOT, 'drawings');
  const sections = [];
  for (const prompt of asked) {
    const rows = [];
    for (const model of models) {
      const log = await readJson(logPath(prompt, model));
      if (!log) continue;
      const before = join(plain, prompt.id, `${model.id}.svg`);
      const cell = (path, missing) => (existsSync(path) ? `<img src="${escape(relative(OUT, path))}" alt="" loading="lazy">` : `<p>${escape(missing)}</p>`);
      const tokens = log.usage ? `${Math.round(log.usage.input / 1000)}K in, ${Math.round(log.usage.output / 1000)}K out${log.usage.cost ? `, $${log.usage.cost.toFixed(2)}` : ''}` : '';
      // A file the site would not take (too big, say) is still shown here, marked, as it was handed in.
      let made = svgPath(prompt, model);
      let refused = '';
      if (!existsSync(made) && log.answer) {
        made = join(runPath(prompt, model), 'drawing.svg');
        await mkdir(runPath(prompt, model), { recursive: true });
        await writeFile(made, log.answer);
        refused = `<strong>Not accepted: ${escape(log.problem ?? log.outcome)}</strong> `;
      }
      rows.push(
        `<section><h3>${escape(model.name)} <small>${escape(log.effort ?? '')}</small></h3><div class="pair">` +
          `<figure>${cell(before, 'no plain-request drawing')}<figcaption>Plain request</figcaption></figure>` +
          `<figure>${cell(made, `${log.outcome}: ${log.problem ?? ''}`)}<figcaption>${refused}With tools: ${log.replies} replies, ${log.views} looks, ${Math.round(log.seconds / 60)} min, ${tokens}, ended ${escape(log.ended)}</figcaption></figure>` +
          `</div></section>`,
      );
    }
    if (rows.length) sections.push(`<h2>${escape(prompt.text)}</h2>\n${rows.join('\n')}`);
  }
  await mkdir(OUT, { recursive: true });
  await writeFile(
    join(OUT, 'compare.html'),
    `<!doctype html>
<meta charset="utf-8">
<title>VectorBench: plain request and with tools</title>
<style>
  body { margin: 32px; background: #000; color: #eef2fa; font: 15px/1.4 system-ui, sans-serif; }
  h1 { font-weight: 300; }
  h2 { margin: 48px 0 8px; font-size: 20px; font-weight: 500; }
  h3 { margin: 28px 0 8px; font-size: 16px; font-weight: 500; }
  small { color: #8c95a8; font-weight: 400; }
  .pair { display: grid; grid-template-columns: repeat(2, minmax(0, 520px)); gap: 16px; }
  figure { margin: 0; }
  img, figure p { display: block; width: 100%; aspect-ratio: 1; margin: 0; background: #fff; object-fit: contain; }
  figure p { display: grid; place-items: center; padding: 16px; box-sizing: border-box; background: #1a1f2b; color: #ffb4a2; text-align: center; }
  figcaption { padding: 6px 0; color: #8c95a8; }
  strong { color: #ffb4a2; font-weight: 500; }
</style>
<h1>Plain request beside the same model with tools</h1>
${sections.join('\n')}
`,
  );
}

// The plain-request drawings are in the repository, not in the npm package: without them there is nothing to compare with.
const COMPARES = existsSync(join(ROOT, 'drawings'));

/** index.html and manifest.json for everything in OUT, and compare.html where there is something to compare with. */
async function writeSheets(asked) {
  // In a clone the manifest is what `npm run arena -- import` reads, so it lists the lineup; a partner's own model is always in.
  await writeSheet({ out: OUT, models: INSTALLED ? models : [...lineup, ...extraModels], prompts });
  if (COMPARES) await writeComparison(asked);
}

/* Run --------------------------------------------------------------------- */

const asked = probe ? [PROBE] : prompts.filter((p) => onlyPrompts.includes(p.id));
if (flag('sheet')) {
  await writeSheets(asked);
  console.log(`Rebuilt ${shown(OUT)}/${COMPARES ? 'compare.html and ' : ''}index.html.`);
  process.exit(0);
}
const wanted = [];
for (const model of models.filter((m) => !onlyModels || onlyModels.includes(m.id)).map(routed)) {
  // Owner's rule, 19 Nov 2026: drawings are made on the Claude and ChatGPT plans only.
  if (!onPlan(model) && !flag('paid')) {
    console.log(`Skipping ${model.name}: it would run on paid API credits${model.via === 'openai' ? ' (--codex puts it on the ChatGPT plan)' : model.via === 'xai' ? ' (--grok-build puts it on the Grok plan)' : ''}. --paid allows that, billed to your own key.`);
    continue;
  }
  if (!onPlan(model) && !process.env[keyOf(model)]) {
    console.log(`Skipping ${model.name}: ${keyOf(model)} is not set.`);
    continue;
  }
  for (const prompt of asked) {
    if (!flag('force') && (await readJson(logPath(prompt, model)))) continue;
    wanted.push({ prompt, model });
  }
}
if (!wanted.length) {
  console.log('Nothing to ask.');
  if (!probe) await writeSheets(asked);
  process.exit(0);
}
console.log(`${wanted.length} runs to make, into ${shown(OUT)}/:`);
for (const { prompt, model } of wanted) console.log(`  ${model.name.padEnd(22)} ${prompt.id}`);
if (flag('dry-run')) process.exit(0);

const imageId = await sandboxImageId(version.image);
if (!imageId) fail(`The sandbox image ${version.image} is missing. \`npm run partner\` (or \`vectorbench draw\`) builds it; the build command itself is in harness/Dockerfile.`);

// Stopped by hand (Ctrl-C): the containers would otherwise sit there for hours.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (running.size) spawnSync('docker', ['rm', '-f', ...running], { stdio: 'ignore' });
    console.error(`\nStopped. The drawings that have an answer are kept: the same command picks up the rest.`);
    process.exit(130);
  });
}

const renderer = await openRenderer();
const queues = new Map();
const lines = [];
for (const job of wanted) {
  const via = job.model.via.split('-')[0];
  if (!queues.has(via)) queues.set(via, []);
  queues.get(via).push(async () => {
    const label = `${job.model.name.padEnd(22)} ${job.prompt.id.padEnd(18)}`;
    // Several runners can share one folder (to add capacity to a long batch):
    // a drawing another one has made since we started, or is making now, is left to it.
    if (!flag('force') && (await readJson(logPath(job.prompt, job.model)))) return;
    const release = await claim(job.prompt, job.model);
    if (!release) return;
    try {
      const { outcome, result, seen } = await ask(job.prompt, job.model, renderer, imageId);
      const u = result.usage;
      const sight = seen ? `  saw ${seen.answer === seen.sent ? 'the number' : `"${seen.answer}" for ${seen.sent}`}; ${seen.seen}` : '';
      const line = `${outcome === 'drawn' ? '✓' : '✗'} ${label} ${outcome.padEnd(8)} ${result.exit.padEnd(11)} ${String(result.replies).padStart(2)} replies ${String(result.looks).padStart(2)} looks ${String(Math.round(result.seconds / 60)).padStart(3)} min  ${Math.round(u.input / 1000)}K in (${Math.round(u.cached / 1000)}K cached) ${Math.round(u.output / 1000)}K out${u.cost != null ? `  $${u.cost.toFixed(2)}${u.costIs === 'estimated' ? ' est.' : u.costIs === 'subscription' ? ' at list, on the subscription' : ''}` : ''}${sight}`;
      lines.push(line);
      console.log(line);
    } catch (error) {
      const line = `! ${label} not answered: ${error instanceof ProviderError ? error.message : (error.stack ?? error)}`;
      lines.push(line);
      console.log(line);
    } finally {
      await release();
    }
  });
}
await Promise.all([...queues.values()].map((tasks) => pool(tasks, CONCURRENCY)));
await renderer.close();

if (!probe) {
  await writeSheets(asked);
  console.log(`\nLook them over in ${COMPARES ? `${shown(OUT)}/compare.html (beside the plain-request drawings) or ` : ''}${shown(OUT)}/index.html.`);
}
await writeFile(join(OUT, 'summary.txt'), lines.join('\n') + '\n');
