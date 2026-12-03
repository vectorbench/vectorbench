// A partner's one command: draws every VectorBench prompt with one model,
// through the same harness, sandbox and budget as our own drawings, and
// leaves a zip to send at https://vectorbench.ai/partners.
//
//   npm run partner -- --model gpt-6.2-astra                 a model in bench.config.mjs
//   npm run partner -- --model gpt-6.2-astra --prompt chessboard    one prompt first, to see the cost
//   npm run partner -- --model grok-5 --via xai --api-model grok-5 --effort high --name "Grok 5"
//                                                            a model we don't list yet
//   --via <provider>   anthropic | openai | gemini | xai | openrouter: whose API answers
//   --api-model <id>   the model's id at that API (default: the --model id)
//   --effort <level>   its highest reasoning setting, up to max
//   --codex            an OpenAI model through the Codex CLI on your ChatGPT plan
//   --api              a Claude model on API credits; without it, through Claude Code on your Claude plan
//   --dry-run          show what would be asked and what is missing, and ask nothing
//   --out <dir>        where to write (default harness/trial-partner/<model>)
//   --concurrency <n>  drawings at once (default 3)
//
// It checks Node, Docker and Chrome, builds the sandbox image the first time
// (a few minutes), then runs scripts/harness.mjs. The API key comes from the
// environment or .env (.env.example has the names), and the run is billed to
// it. A drawing that has an answer is not asked again, so the same command
// picks up where a stopped run left off: the first answer stands.

import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { models as lineup, prompts, upcomingModels } from '../bench.config.mjs';
import { KEYS } from '../harness/adapters/index.mjs';
import { HARNESS } from '../harness/request.mjs';
import { IMAGE } from '../harness/sandbox.mjs';

const ROOT = new URL('../', import.meta.url).pathname;
const SITE = 'https://vectorbench.ai';
const PROVIDERS = ['anthropic', 'openai', 'gemini', 'xai', 'openrouter'];
const CHROMES = [
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

try {
  process.loadEnvFile(join(ROOT, '.env'));
} catch {}

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const dryRun = flag('dry-run');
const stop = (message) => {
  console.error(message);
  process.exit(1);
};
const works = (command, commandArgs) => spawnSync(command, commandArgs, { stdio: 'ignore' }).status === 0;

/* The model ---------------------------------------------------------------- */

const id = option('model');
if (!id || id.startsWith('--') || id.includes(',')) stop(`Name one model: npm run partner -- --model <id>\nThe ones we list: ${[...lineup, ...upcomingModels].map((m) => m.id).join(', ')}.\nAny other: add --via <${PROVIDERS.join('|')}> --effort <its highest reasoning setting>.`);

let model = [...lineup, ...upcomingModels].find((m) => m.id === id);
let extra = null;
if (!model) {
  const via = option('via');
  const effort = option('effort');
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(id)) stop(`"${id}" can't be a model id here: use lower-case letters, digits, dots and hyphens, like gpt-6.2-astra. --api-model takes the id the API knows it by.`);
  if (!PROVIDERS.includes(via)) stop(`"${id}" isn't in bench.config.mjs. To draw with it anyway, say whose API answers: --via <${PROVIDERS.join('|')}>, with --api-model <its id there> if that differs.`);
  if (!effort) stop('Say the reasoning setting to ask at: --effort <level>. The rule is the highest the model has, up to max.');
  model = extra = { id, name: option('name') ?? id, provider: via, via, model: option('api-model') ?? id, effort };
} else if (option('via') || option('effort') || option('api-model')) {
  stop(`${model.name} is in bench.config.mjs, which already says how it is asked (${model.via}, effort ${model.effort}): leave out --via, --effort and --api-model.`);
}

const wantedPrompts = option('prompt')?.split(',').filter(Boolean) ?? prompts.map((p) => p.id);
for (const p of wantedPrompts) if (!prompts.some((x) => x.id === p)) stop(`There is no prompt "${p}". The prompts: ${prompts.map((x) => x.id).join(', ')}.`);

/* What it runs on ---------------------------------------------------------- */

const missing = [];
const route = model.via === 'anthropic' && !flag('api') ? 'Claude Code' : model.via === 'openai' && flag('codex') ? 'Codex' : 'API';
if (Number(process.versions.node.split('.')[0]) < 22) missing.push(`Node.js 22 or later (this is ${process.versions.node}).`);
if (route === 'Claude Code' && !works('claude', ['--version'])) missing.push('Claude Code, installed and signed in (or pass --api to use ANTHROPIC_API_KEY).');
if (route === 'Codex' && !works(process.env.CODEX_BIN || 'codex', ['--version'])) missing.push('The Codex CLI, installed and signed in.');
const keyName = KEYS[model.via];
if (route === 'API' && !process.env[keyName]) missing.push(`${keyName}, in the environment or in .env.`);
if (!works('docker', ['info'])) missing.push('Docker, installed and running: each drawing is made in a container with no network.');
const chrome = process.env.CHROME_PATH || CHROMES.find((path) => existsSync(path));
if (!chrome || !existsSync(chrome)) missing.push('Chrome or Chromium, to check each drawing renders. Set CHROME_PATH if it is installed somewhere unusual.');
if (!existsSync(join(ROOT, 'node_modules', 'playwright-core'))) missing.push('The dependencies: run `npm ci` first.');

if (missing.length) {
  console.error(`Missing:\n${missing.map((line) => `  - ${line}`).join('\n')}`);
  if (!dryRun) process.exit(1);
}

const OUT = resolve(option('out') ?? join(ROOT, 'harness', 'trial-partner', model.id));
const shown = (path) => relative(process.cwd(), path) || '.';
console.log(`${model.name} (${model.model}, effort ${model.effort}) on ${route === 'API' ? `${model.via}'s API, billed to your ${keyName}` : `${route}, on your plan`}: ${wantedPrompts.length} prompt${wantedPrompts.length === 1 ? '' : 's'}, into ${shown(OUT)}/.`);

if (!dryRun && !works('docker', ['image', 'inspect', IMAGE])) {
  console.log(`\nBuilding the sandbox image ${IMAGE}. This happens once and takes a few minutes.`);
  const built = spawnSync('docker', ['build', '--network', 'host', '--build-context', 'site=worker', '-t', IMAGE, 'harness/'], { cwd: ROOT, stdio: 'inherit' });
  if (built.status !== 0) stop('The sandbox image did not build; the lines above say why.');
}

/* Draw --------------------------------------------------------------------- */

// --paid: the partner's own key pays, which is what a partner run is.
const harnessArgs = ['scripts/harness.mjs', '--model', model.id, '--prompt', wantedPrompts.join(','), '--out', OUT, '--paid'];
for (const name of ['codex', 'api', 'dry-run']) if (flag(name)) harnessArgs.push(`--${name}`);
if (option('concurrency')) harnessArgs.push('--concurrency', option('concurrency'));
const ran = spawnSync(process.execPath, harnessArgs, {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env, ...(chrome && { CHROME_PATH: chrome }), ...(extra && { VB_EXTRA_MODELS: JSON.stringify([extra]) }) },
});
if (dryRun) process.exit(ran.status ?? 1);

/* Hand over ---------------------------------------------------------------- */

// The site takes drawings named after their prompt: drawings/<prompt id>.svg.
const DRAWINGS = join(OUT, 'drawings');
rmSync(DRAWINGS, { recursive: true, force: true });
mkdirSync(DRAWINGS, { recursive: true });
const drawn = wantedPrompts.filter((p) => existsSync(join(OUT, p, `${model.id}.svg`)));
for (const p of drawn) copyFileSync(join(OUT, p, `${model.id}.svg`), join(DRAWINGS, `${p}.svg`));
const notDrawn = wantedPrompts.filter((p) => !drawn.includes(p));

console.log(`\n${drawn.length} of ${wantedPrompts.length} drawn.`);
if (notDrawn.length) console.log(`Not drawn: ${notDrawn.join(', ')}. ${shown(join(OUT, 'summary.txt'))} says how each run ended. One the API failed on is asked again by the same command; one the model answered badly is its answer, and stays out.`);
if (!drawn.length) process.exit(1);

const ZIP = join(OUT, 'vectorbench-drawings.zip');
rmSync(ZIP, { force: true });
let send = `the SVG files in ${shown(DRAWINGS)}/`;
try {
  execFileSync('zip', ['-qrX', ZIP, 'drawings'], { cwd: OUT, stdio: 'ignore' });
  send = shown(ZIP);
} catch {}

console.log(`
Look them over: ${shown(join(OUT, 'index.html'))}
Send them:      ${SITE}/partners, sign in, choose the model, and drop in ${send}
Made with:      VectorBench harness ${HARNESS.version} (sandbox ${IMAGE}), ${route === 'API' ? `${model.via} API` : route}, effort ${model.effort}`);
