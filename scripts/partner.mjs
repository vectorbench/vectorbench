// A partner's one command: draws every VectorBench prompt with one model,
// through the same harness, sandbox and budget as our own drawings, and
// leaves a zip to send at https://vectorbench.ai/partners.
//
// Without --local the drawings are made on GitHub's runners, on the partner's
// own API key, and GitHub signs each one with a record of what was asked
// (scripts/verified.mjs): the site can then check the model and the reasoning
// setting instead of taking the sender's word. With --local they are made on
// this machine, as before, and nothing vouches for them but our review.
//
//   npx vectorbench@latest draw --model gpt-6.2-astra        no clone needed
//   npm run partner -- --model gpt-6.2-astra                 the same, in a clone; a model in bench.config.mjs
//   npm run partner -- --model gpt-6.2-astra --prompt chessboard    one prompt first, to see the cost
//   npm run partner -- --model grok-5 --via xai --api-model grok-5 --effort high --name "Grok 5"
//                                                            a model we don't list yet
//   --via <provider>   anthropic | openai | gemini | xai | openrouter: whose API answers
//   --api-model <id>   the model's id at that API (default: the --model id)
//   --effort <level>   its highest reasoning setting, up to max
//   --local            draw on this machine, unsigned: the only way to use a Claude, ChatGPT
//                      or Grok plan instead of an API key. The options below it are for --local.
//   --yes              (signed runs) don't ask before making the repository and storing the key
//   --repo <o/name>    (signed runs) the public repository of yours to run in (default <you>/vectorbench-runs)
//   --keep-secret      (signed runs) leave the key stored as the repository's secret afterwards
//   --collect <run>    (signed runs) fetch the drawings of a run that was left to finish
//   --codex            an OpenAI model through the Codex CLI on your ChatGPT plan; the default
//                      when OPENAI_API_KEY isn't set and Codex is installed
//   --grok-build       an xAI model through Grok Build on your Grok plan; the default
//                      when XAI_API_KEY isn't set and Grok Build is installed
//   --api              a Claude model on API credits; without it, through Claude Code on your Claude plan
//   --dry-run          show what would be asked and what is missing, and ask nothing
//   --out <dir>        where to write (default harness/trial-partner/<model> in a clone,
//                      ./vectorbench-drawings/<model> when run with npx)
//   --concurrency <n>  drawings at once (default 3)
//
// It checks Node, Docker and Chrome, builds the sandbox image the first time
// (a few minutes), then runs scripts/harness.mjs. The API key comes from the
// environment or a .env file where the command is typed (.env.example has the
// names), and the run is billed to it. A drawing that has an answer is not asked again, so the same command
// picks up where a stopped run left off: the first answer stands.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { models as lineup, prompts, upcomingModels } from '../bench.config.mjs';
import { KEYS } from '../harness/adapters/index.mjs';
import { HARNESS } from '../harness/request.mjs';
import { IMAGE } from '../harness/sandbox.mjs';
import { INSTALLED, PROVIDERS, ROOT, check, findChrome, loadEnv, works } from './doctor.mjs';
import { collect, runVerified } from './verified.mjs';
import { zipFolder } from './zip.mjs';

// How this was called, for the examples it prints: bin/vectorbench.mjs says `vectorbench draw`.
const COMMAND = process.env.VB_COMMAND || 'npm run partner --';

loadEnv();

const OPTIONS = `  --model <id>       the model to draw with (the only one that is needed)
  --prompt <ids>     only these prompts, comma-separated: one first shows the cost (\`vectorbench prompts\` lists them)
  --via <provider>   for a model we don't list: whose API answers (${PROVIDERS.join(', ')})
  --api-model <id>   for a model we don't list: its id at that API, if it differs from --model
  --effort <level>   for a model we don't list: its highest reasoning setting, up to max
  --name <name>      for a model we don't list: what to call it
  --dry-run          show what would be asked and what is missing, and ask nothing
  --out <dir>        where to write

The drawings are made on GitHub, on your API key, and signed, so the site can check the model and reasoning setting:
  --yes              don't ask before making the repository and storing the key as its secret
  --repo <o/name>    the public repository of yours to run in (default <you>/vectorbench-runs)
  --keep-secret      leave the key stored as the repository's secret afterwards
  --collect <run>    fetch the drawings of a run you left to finish

  --local            draw on this machine instead, unsigned (the only way to use a plan rather than an API key):
  --codex            an OpenAI model through the Codex CLI, on your ChatGPT plan (the default when OPENAI_API_KEY isn't set)
  --grok-build       an xAI model through Grok Build, on your Grok plan (the default when XAI_API_KEY isn't set)
  --api              a Claude model on ANTHROPIC_API_KEY, instead of Claude Code on your Claude plan
  --concurrency <n>  drawings at once (default 3)`;
const VALUED = ['model', 'prompt', 'via', 'api-model', 'effort', 'name', 'out', 'concurrency', 'repo', 'collect'];
const FLAGS = ['codex', 'grok-build', 'api', 'dry-run', 'help', 'local', 'yes', 'keep-secret'];
const LOCAL_ONLY = ['codex', 'grok-build', 'api', 'concurrency'];

// --name=value is the same as --name value.
const args = process.argv.slice(2).flatMap((arg) => (/^--[a-z-]+=/.test(arg) ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg]));
const flag = (name) => args.includes(`--${name}`);
const option = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const dryRun = flag('dry-run');
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

if (flag('help') || args.includes('-h')) {
  console.log(`${COMMAND} --model <id> [options]\n\n${OPTIONS}\n\nThe models we list: ${[...lineup, ...upcomingModels].map((m) => m.id).join(', ')}.`);
  process.exit(0);
}
// A mistyped option would otherwise be dropped without a word, and the run would not be the one that was meant.
for (let i = 0; i < args.length; i++) {
  const name = args[i].startsWith('--') ? args[i].slice(2) : null;
  if (name === null) stop(`"${args[i]}" isn't an option. The options:\n\n${OPTIONS}`);
  if (VALUED.includes(name)) {
    if (args[i + 1] === undefined || args[i + 1].startsWith('--')) stop(`--${name} takes a value. The options:\n\n${OPTIONS}`);
    i++;
  } else if (!FLAGS.includes(name)) stop(`There is no --${name} option. The options:\n\n${OPTIONS}`);
}
if (option('concurrency') && !/^[1-9]\d*$/.test(option('concurrency'))) stop('--concurrency takes a whole number, 1 or more.');

const { version: VERSION } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const SITE = 'https://vectorbench.ai';

// A run that was left to finish: its drawings, once it has.
if (option('collect')) {
  if (!/^\d+$/.test(option('collect'))) stop('--collect takes the run\'s number, from its address on GitHub.');
  const login = spawnSync(process.env.GH_BIN || 'gh', ['api', 'user', '--jq', '.login'], { encoding: 'utf8' }).stdout?.trim();
  if (!option('repo') && !login) stop('Sign in to GitHub first (`gh auth login`), or name the repository with --repo <owner/name>.');
  try {
    collect({ repo: option('repo') ?? `${login}/vectorbench-runs`, runId: option('collect'), out: option('out') && resolve(option('out')), command: COMMAND, site: SITE, modelId: option('model') });
  } catch (error) {
    stop(error.message);
  }
  process.exit(0);
}

/* The model ---------------------------------------------------------------- */

const id = option('model');
if (!id || id.includes(',')) stop(`Name one model: ${COMMAND} --model <id>\nThe ones we list: ${[...lineup, ...upcomingModels].map((m) => m.id).join(', ')}.\nAny other: add --via <${PROVIDERS.join('|')}> --effort <its highest reasoning setting>.\n\nThe options:\n\n${OPTIONS}`);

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

const keyName = KEYS[model.via];
const shown = (path) => relative(process.cwd(), path) || '.';

// Signed, on GitHub, unless told to stay here.
if (!flag('local')) {
  const stray = LOCAL_ONLY.filter((name) => flag(name));
  if (stray.length) stop(`--${stray[0]} is for a run on this machine: add --local. Without it the drawings are made on GitHub, on your API key, and signed.`);
  await runVerified({
    model,
    extra,
    prompts: wantedPrompts,
    keyName,
    out: resolve(option('out') ?? join('vectorbench-drawings', model.id)),
    version: VERSION,
    command: COMMAND,
    flags: { dryRun, yes: flag('yes'), keepSecret: flag('keep-secret'), repo: option('repo') },
    stop,
    site: SITE,
  });
  process.exit(0);
}
// An OpenAI model with no API key goes to the ChatGPT plan when the Codex CLI is here, without being told to.
const codexBin = process.env.CODEX_BIN || 'codex';
const codex = model.via === 'openai' && (flag('codex') || (!process.env[keyName] && works(codexBin, ['--version'])));
// The same for an xAI model and the Grok plan, with Grok Build.
const grokBin = process.env.GROK_BIN || 'grok';
const grokBuild = model.via === 'xai' && (flag('grok-build') || (!process.env[keyName] && works(grokBin, ['--version'])));
const route = model.via === 'anthropic' && !flag('api') ? 'Claude Code' : codex ? 'Codex' : grokBuild ? 'Grok Build' : 'API';
const chrome = findChrome();
const missing = check({ model, route });

if (missing.length) {
  console.error(`Missing:\n${missing.map((line) => `  - ${line}`).join('\n')}`);
  if (!dryRun) process.exit(1);
}

// From a clone the drawings stay in it; run with npx, they land where the command was typed.
const OUT = resolve(option('out') ?? (INSTALLED ? join('vectorbench-drawings', model.id) : join(ROOT, 'harness', 'trial-partner', model.id)));
console.log(`${model.name} (${model.model}, effort ${model.effort}) on ${route === 'API' ? `${model.via}'s API, billed to your ${keyName}` : `${route}, on your plan`}: ${wantedPrompts.length} prompt${wantedPrompts.length === 1 ? '' : 's'}, into ${shown(OUT)}/.`);

if (!dryRun && !works('docker', ['image', 'inspect', IMAGE])) {
  console.log(`\nBuilding the sandbox image ${IMAGE}. This happens once and takes a few minutes.`);
  const built = spawnSync('docker', ['build', '--network', 'host', '--build-context', 'site=worker', '-t', IMAGE, 'harness/'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, DOCKER_BUILDKIT: '1' } });
  if (built.status !== 0) stop('The sandbox image did not build; the lines above say why.');
}

/* Draw --------------------------------------------------------------------- */

// --paid: the partner's own key pays, which is what a partner run is.
const harnessArgs = ['scripts/harness.mjs', '--model', model.id, '--prompt', wantedPrompts.join(','), '--out', OUT, '--paid'];
for (const name of ['api', 'dry-run']) if (flag(name)) harnessArgs.push(`--${name}`);
if (codex) harnessArgs.push('--codex');
if (grokBuild) harnessArgs.push('--grok-build');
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
writeFileSync(ZIP, zipFolder(OUT, 'drawings'));

console.log(`
Look them over: ${shown(join(OUT, 'index.html'))}
Send them:      ${SITE}/partners, sign in, choose the model, and drop in ${shown(ZIP)}
Unsigned:       made on this machine, so the site has only your word for the model. Without --local, GitHub draws and signs them.
Made with:      VectorBench harness ${HARNESS.version} (sandbox ${IMAGE}), ${route === 'API' ? `${model.via} API` : route}, effort ${model.effort}`);
