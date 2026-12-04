// A verified drawing run: the drawings are made on a GitHub-hosted runner by
// our own workflow (.github/workflows/draw.yml, called from a repository of
// the partner's), and GitHub signs each drawing with a record of the run. The
// signature names the workflow and commit that made it, so the model and the
// reasoning setting in the record are the ones our code asked for: nothing on
// the partner's machine is in a position to change them.
//
// Their API key is stored as a secret of their own repository, encrypted by
// `gh` before it leaves the machine. It goes from GitHub's runner to the
// provider's API and nowhere else: not to us, and not into a log.
//
//   runVerified(...)     what `vectorbench draw` does (scripts/partner.mjs):
//                        drives the run with the GitHub CLI and leaves one zip
//   node scripts/verified.mjs plan       on the runner, first: the prompts to draw ($MODEL, $PROMPTS), as the
//                        workflow's matrix; an unknown prompt or a malformed model id ends the run here
//   node scripts/verified.mjs record --out <dir> --model <id> --prompt <id>
//                        on the runner, after the harness: writes
//                        <dir>/verified/<prompt>.svg and <prompt>.run.json,
//                        the two files the workflow signs
//
// The zip, for https://vectorbench.ai/partners:
//   drawings/<prompt>.svg                       the drawing, as the model made it
//   runs/<prompt>.json                          the record (RECORD_VERSION below)
//   attestations/<prompt>.sigstore.json         GitHub's signature over both

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { models as lineup, prompts as allPrompts, upcomingModels } from '../bench.config.mjs';
import { zip } from './zip.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** The repository whose workflow draws, and the workflow. The site accepts no other signer (worker/attest.js). */
export const SOURCE = 'vectorbench/vectorbench';
export const WORKFLOW = '.github/workflows/draw.yml';
/** The partner's repository the runs happen in, and the file there that calls ours. */
export const RUNS_REPO = 'vectorbench-runs';
export const CALLER = '.github/workflows/vectorbench.yml';
/** Bump when the record's fields change meaning. */
export const RECORD_VERSION = 1;

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/* On the runner ------------------------------------------------------------ */

/**
 * The record of one drawing, from the harness's own log of it: what was asked
 * of whom, what answered, and which run on GitHub it was. `env` is the
 * runner's environment (GITHUB_*); `source` is the commit of ours that ran.
 */
export function record({ log, svg, version, listed = false, env = process.env, source = {} }) {
  return {
    vectorbench: RECORD_VERSION,
    package: version,
    prompt: log.prompt,
    // `listed`: the model is one in bench.config.mjs at this commit, asked the way it says. Any other was
    // described by whoever started the run (--via, --api-model, --effort), and the id is only their name for it.
    model: { id: log.model, via: log.via, apiModel: log.apiModel, effort: log.effort, listed },
    route: log.route,
    baseUrl: log.baseUrl,
    servedModel: log.servedModel ?? null,
    responseIds: log.responseIds ?? [],
    harness: log.harness,
    askedAt: log.askedAt,
    seconds: log.seconds,
    replies: log.replies,
    views: log.views,
    ended: log.ended,
    outcome: log.outcome,
    usage: log.usage ? { input: log.usage.input, cached: log.usage.cached, output: log.usage.output, cost: log.usage.cost ?? null, costIs: log.usage.costIs } : null,
    svgSha256: svg == null ? null : sha256(svg),
    github: {
      repository: env.GITHUB_REPOSITORY ?? null,
      runId: env.GITHUB_RUN_ID ?? null,
      runAttempt: env.GITHUB_RUN_ATTEMPT ?? null,
      workflow: source.ref ?? null,
      commit: source.sha ?? null,
    },
  };
}

/** The workflow's matrix: `prompts=["id", ...]`, from what the caller asked for. */
export function plan({ model, prompts }) {
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(model ?? '')) throw new Error(`"${model}" can't be a model id: lower-case letters, digits, dots and hyphens.`);
  const known = allPrompts.map((p) => p.id);
  const wanted = (prompts ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  for (const id of wanted) if (!known.includes(id)) throw new Error(`There is no prompt "${id}". The prompts: ${known.join(', ')}.`);
  return `prompts=${JSON.stringify(wanted.length ? known.filter((id) => wanted.includes(id)) : known)}`;
}

function recordCommand(args) {
  const option = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
  const [out, model, prompt] = ['out', 'model', 'prompt'].map(option);
  if (!out || !model || !prompt) throw new Error('record takes --out <dir> --model <id> --prompt <id>');
  const logFile = join(out, 'log', prompt, `${model}.json`);
  if (!existsSync(logFile)) throw new Error(`There is no log of ${model} drawing ${prompt}: the model was not asked, or the provider did not answer. Nothing to sign.`);
  const log = JSON.parse(readFileSync(logFile, 'utf8'));
  const svgFile = join(out, prompt, `${model}.svg`);
  // The bytes that are signed are the bytes that are sent: the file as the harness wrote it.
  const svg = log.outcome === 'drawn' && existsSync(svgFile) ? readFileSync(svgFile) : null;
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const folder = join(out, 'verified');
  mkdirSync(folder, { recursive: true });
  if (svg) writeFileSync(join(folder, `${prompt}.svg`), svg);
  const known = [...lineup, ...upcomingModels].find((m) => m.id === log.model);
  const listed = Boolean(known) && known.via === log.via && known.model === log.apiModel && known.effort === log.effort && log.route === log.via;
  const made = record({ log, svg, version, listed, source: { ref: process.env.VB_WORKFLOW_REF, sha: process.env.VB_WORKFLOW_SHA } });
  writeFileSync(join(folder, `${prompt}.run.json`), JSON.stringify(made, null, 2) + '\n');
  console.log(`${prompt}: ${log.outcome}${svg ? `, sha256 ${made.svgSha256}` : ''}`);
}

/* On the partner's machine -------------------------------------------------- */

/** The workflow in the partner's repository: it only calls ours, at the tag of this package's version. */
export const callerWorkflow = (version) => `# Written by \`vectorbench draw\`. It calls VectorBench's own drawing workflow, which
# runs on GitHub's runner and signs what it draws: https://vectorbench.ai/partners
name: VectorBench drawings
run-name: \${{ inputs.model }}

on:
  workflow_dispatch:
    inputs:
      model: { description: 'The model to draw with', required: true, type: string }
      prompts: { description: 'Prompt ids, comma-separated (empty: all)', required: false, type: string, default: '' }
      via: { description: "For a model we don't list: whose API answers", required: false, type: string, default: '' }
      api_model: { description: "For a model we don't list: its id at that API", required: false, type: string, default: '' }
      effort: { description: "For a model we don't list: its highest reasoning setting", required: false, type: string, default: '' }

permissions: {}

jobs:
  draw:
    permissions:
      contents: read
      id-token: write
      attestations: write
    uses: ${SOURCE}/${WORKFLOW}@v${version}
    with:
      model: \${{ inputs.model }}
      prompts: \${{ inputs.prompts }}
      via: \${{ inputs.via }}
      api_model: \${{ inputs.api_model }}
      effort: \${{ inputs.effort }}
    secrets:
      ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}
      OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
      GEMINI_API_KEY: \${{ secrets.GEMINI_API_KEY }}
      XAI_API_KEY: \${{ secrets.XAI_API_KEY }}
      OPENROUTER_API_KEY: \${{ secrets.OPENROUTER_API_KEY }}
`;

/**
 * The zip to send, from the folders `gh run download` leaves (one per
 * drawing, each holding <prompt>.svg, <prompt>.run.json and
 * <prompt>.sigstore.json). Returns { zip, drawn, failed }: the prompts with a
 * signed drawing, and those the run recorded without one.
 */
export function pack(downloaded) {
  const entries = [];
  const drawn = [];
  const failed = [];
  for (const folder of readdirSync(downloaded, { withFileTypes: true }).filter((item) => item.isDirectory()).map((item) => item.name).sort()) {
    const files = readdirSync(join(downloaded, folder));
    const runFile = files.find((name) => name.endsWith('.run.json'));
    if (!runFile) continue;
    const prompt = runFile.slice(0, -'.run.json'.length);
    const bundle = `${prompt}.sigstore.json`;
    if (!files.includes(bundle)) continue;
    if (!files.includes(`${prompt}.svg`)) {
      failed.push(prompt);
      continue;
    }
    drawn.push(prompt);
    entries.push({ name: `drawings/${prompt}.svg`, data: readFileSync(join(downloaded, folder, `${prompt}.svg`)) });
    entries.push({ name: `runs/${prompt}.json`, data: readFileSync(join(downloaded, folder, runFile)) });
    entries.push({ name: `attestations/${bundle}`, data: readFileSync(join(downloaded, folder, bundle)) });
  }
  return { zip: entries.length ? zip(entries) : null, drawn, failed };
}

const GH = () => process.env.GH_BIN || 'gh';
/** Runs gh and answers { ok, out, err }. `input` goes to its standard input, which is how a key is handed over: never as an argument. */
function gh(args, { input, show = false } = {}) {
  const ran = spawnSync(GH(), args, { encoding: 'utf8', input, stdio: show ? ['ignore', 'inherit', 'inherit'] : ['pipe', 'pipe', 'pipe'], env: { ...process.env, GH_PROMPT_DISABLED: '1' } });
  return { ok: ran.status === 0, out: (ran.stdout ?? '').trim(), err: (ran.stderr ?? '').trim() };
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * `vectorbench draw`: has GitHub draw `prompts` with `model` on the partner's
 * own key, and leaves the signed zip in `out`. `stop(message)` ends the
 * command; `flags` are { dryRun, yes, keepSecret }. `extra` is set for a
 * model we don't list ({ via, model, effort }).
 */
export async function runVerified({ model, extra, prompts, keyName, out, version, command, flags, stop, site }) {
  const shown = (path) => relative(process.cwd(), path) || '.';
  const key = process.env[keyName];
  const problems = [];
  if (!gh(['--version']).ok) problems.push('The GitHub CLI (`gh`): https://cli.github.com. The run happens on GitHub, in a repository of yours.');
  else if (!gh(['auth', 'status', '--hostname', 'github.com']).ok) problems.push('A GitHub sign-in: run `gh auth login -s workflow`.');
  if (!key) problems.push(`${keyName}, in the environment or in a .env file here. It is stored as a secret of your own repository and used only by the run.`);

  console.log(`${model.name} (${model.model}, effort ${model.effort}) on ${model.via}'s API, billed to your ${keyName}: ${prompts.length} prompt${prompts.length === 1 ? '' : 's'}, drawn on GitHub and signed.`);
  if (problems.length) {
    console.error(`Missing:\n${problems.map((line) => `  - ${line}`).join('\n')}\n\nTo draw on this machine instead, unsigned: ${command} --model ${model.id} --local`);
    if (!flags.dryRun) process.exit(1);
  }

  const login = problems.length ? '<you>' : gh(['api', 'user', '--jq', '.login']).out;
  const repo = flags.repo ?? `${login}/${RUNS_REPO}`;
  console.log(`
What this does:
  1. Uses the public repository ${repo} on GitHub (made if it isn't there), with one workflow that calls ${SOURCE}@v${version}.
  2. Stores ${keyName} there as an encrypted secret. Only the run can read it; it is deleted when the run ends${flags.keepSecret ? ' (kept, with --keep-secret)' : ''}.
  3. Starts the run: one job for each prompt, on GitHub's runners. Each asks ${model.model} at effort ${model.effort}, and GitHub signs the drawing with a record of what was asked.
  4. Downloads the drawings and signatures into ${shown(out)}/.
The repository is public, so anyone signed in to GitHub can see the run's log and its drawings. Your key is masked in the log.`);
  if (flags.dryRun) return;

  if (!flags.yes) {
    if (!process.stdin.isTTY) stop(`\nAdd --yes to go ahead without being asked.`);
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await ask.question('\nGo ahead? [y/N] ')).trim().toLowerCase();
    ask.close();
    if (!['y', 'yes'].includes(answer)) stop('Nothing was done.');
  }

  /* The repository and its workflow. */
  const seen = gh(['repo', 'view', repo, '--json', 'visibility', '--jq', '.visibility']);
  if (!seen.ok) {
    if (flags.repo) stop(`There is no repository ${repo} that this sign-in can see.`);
    const made = gh(['repo', 'create', repo, '--public', '--add-readme', '--description', 'Drawings for VectorBench, made and signed on GitHub (https://vectorbench.ai/partners)']);
    if (!made.ok) stop(`Couldn't make ${repo}: ${made.err}`);
    console.log(`\nMade https://github.com/${repo}.`);
  } else if (seen.out !== 'PUBLIC') {
    stop(`${repo} is private. GitHub signs runs for free only in a public repository: make it public, or name another with --repo <owner/name>.`);
  }

  const wanted = callerWorkflow(version);
  const current = gh(['api', `repos/${repo}/contents/${CALLER}`, '--jq', '[.sha, .content] | @tsv']);
  const [currentSha, currentContent] = current.ok ? current.out.split('\t') : [];
  if (!current.ok || Buffer.from(currentContent.replaceAll('\\n', ''), 'base64').toString() !== wanted) {
    const put = gh(['api', '-X', 'PUT', `repos/${repo}/contents/${CALLER}`, '-f', `message=VectorBench drawing workflow, v${version}`, '-f', `content=${Buffer.from(wanted).toString('base64')}`, ...(currentSha ? ['-f', `sha=${currentSha}`] : [])]);
    if (!put.ok) stop(/workflow/i.test(put.err) ? `GitHub refused the workflow file: this sign-in may not write workflows. Run \`gh auth refresh -h github.com -s workflow\`, then this command again.` : `Couldn't write ${CALLER} to ${repo}: ${put.err}`);
  }

  /* The key, the run, and the key's removal whatever happens. */
  const stored = gh(['secret', 'set', keyName, '--repo', repo], { input: key });
  if (!stored.ok) stop(`Couldn't store ${keyName} as a secret of ${repo}: ${stored.err}`);
  const forget = () => {
    if (flags.keepSecret) return;
    const gone = gh(['secret', 'delete', keyName, '--repo', repo]);
    console.log(gone.ok ? `Deleted the secret ${keyName} from ${repo}.` : `Couldn't delete the secret ${keyName} from ${repo} (${gone.err}): delete it at https://github.com/${repo}/settings/secrets/actions`);
  };
  let interrupted = false;
  process.once('SIGINT', () => {
    interrupted = true;
  });

  let runId;
  try {
    const before = new Date(Date.now() - 5000).toISOString();
    const inputs = { model: model.id, prompts: prompts.length === allPrompts.length ? '' : prompts.join(','), ...(extra && { via: extra.via, api_model: extra.model, effort: extra.effort }) };
    // A workflow file just written takes a moment to be known to Actions.
    let started;
    for (let attempt = 0; attempt < 6; attempt++) {
      started = gh(['workflow', 'run', CALLER.split('/').pop(), '--repo', repo, ...Object.entries(inputs).flatMap(([name, value]) => ['-f', `${name}=${value}`])]);
      if (started.ok) break;
      await sleep(5000);
    }
    if (!started.ok) stop(`Couldn't start the run in ${repo}: ${started.err}`);
    for (let attempt = 0; attempt < 30 && !runId; attempt++) {
      await sleep(2000);
      const listed = gh(['run', 'list', '--repo', repo, '--workflow', CALLER.split('/').pop(), '--event', 'workflow_dispatch', '--limit', '5', '--json', 'databaseId,createdAt']);
      runId = listed.ok ? JSON.parse(listed.out || '[]').find((run) => run.createdAt >= before)?.databaseId : undefined;
    }
    if (!runId) stop(`The run was started, but it isn't listed yet: look at https://github.com/${repo}/actions, and when it is done run \`${command} --collect <run id> --repo ${repo}\`.`);
    console.log(`\nRunning: https://github.com/${repo}/actions/runs/${runId}\nEach drawing has up to an hour. This waits for all of them; if you stop it, collect the drawings later with \`${command} --collect ${runId}\`.\n`);
    gh(['run', 'watch', String(runId), '--repo', repo, '--interval', '30'], { show: true });
  } finally {
    // Stopped by hand, the run goes on with the key it was given: say so rather than pull the key from under it.
    if (interrupted) console.log(`\nStopped waiting. The run goes on, and ${keyName} stays a secret of ${repo} until you run \`${command} --collect ${runId ?? '<run id>'}\`.`);
    else forget();
  }
  if (interrupted) process.exit(130);
  return collect({ repo, runId, out, command, site, modelId: model.id });
}

/** Downloads a finished run's drawings and signatures, and packs the zip. */
export function collect({ repo, runId, out, command, site, modelId, keyName, flags = {} }) {
  const shown = (path) => relative(process.cwd(), path) || '.';
  const state = gh(['run', 'view', String(runId), '--repo', repo, '--json', 'status,conclusion,displayTitle']);
  if (!state.ok) throw new Error(`There is no run ${runId} in ${repo} that this sign-in can see: ${state.err}`);
  const { status, displayTitle } = JSON.parse(state.out);
  if (status !== 'completed') throw new Error(`Run ${runId} is still going: https://github.com/${repo}/actions/runs/${runId}`);
  if (keyName && !flags.keepSecret) gh(['secret', 'delete', keyName, '--repo', repo]);

  const scratch = mkdtempSync(join(tmpdir(), 'vectorbench-run-'));
  try {
    const got = gh(['run', 'download', String(runId), '--repo', repo, '--dir', scratch, '--pattern', 'drawing-*']);
    if (!got.ok && !readdirSync(scratch).length) throw new Error(`Run ${runId} left no drawings: its log says why, at https://github.com/${repo}/actions/runs/${runId}`);
    const { zip: packed, drawn, failed } = pack(scratch);
    const id = modelId ?? displayTitle;
    const folder = out ?? join('vectorbench-drawings', id);
    mkdirSync(folder, { recursive: true });
    console.log(`\n${drawn.length} drawn and signed${failed.length ? `; not drawn: ${failed.join(', ')} (the model's answer was not a drawing, and that is its answer)` : ''}.`);
    if (!packed) throw new Error(`Nothing to send. The run: https://github.com/${repo}/actions/runs/${runId}`);
    const file = join(folder, 'vectorbench-verified.zip');
    writeFileSync(file, packed);
    console.log(`
Send them:  ${site}/partners, sign in, choose the model, and drop in ${shown(file)}
The run:    https://github.com/${repo}/actions/runs/${runId}
The site checks GitHub's signature on each drawing, so the model and reasoning setting shown are the ones the run asked for.`);
    return { file, drawn, failed };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === 'record') recordCommand(rest);
    else if (command === 'plan') console.log(plan({ model: process.env.MODEL, prompts: process.env.PROMPTS }));
    else throw new Error('node scripts/verified.mjs plan | record --out <dir> --model <id> --prompt <id>');
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
