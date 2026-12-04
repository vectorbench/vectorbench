// Signed runs: `vectorbench draw` drives a run on GitHub (scripts/verified.mjs),
// and the site reads the model from the signed record (worker/partner.js
// readSigned). GitHub itself is stood in for by a script; the signature check
// has its own tests (test/attest.test.mjs).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { models, prompts } from '../bench.config.mjs';
import { CALLER, SOURCE, WORKFLOW, callerWorkflow, pack, plan, record } from '../scripts/verified.mjs';
import { SetupError, readSigned } from '../worker/partner.js';

const PARTNER = fileURLToPath(new URL('../scripts/partner.mjs', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const draw = (args, env = {}, cwd) => spawnSync(process.execPath, [PARTNER, ...args], { encoding: 'utf8', cwd, env: { ...process.env, VB_COMMAND: 'vectorbench draw', ...env } });
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const MODEL = models.find((m) => m.id === 'gpt-6.2-astra');
const PROMPT = prompts[0].id;
// Stands in for an API key, to follow where one goes. Put together here so nothing reads as a key.
const PRETEND_KEY = ['pretend', 'key', 'for', 'the', 'test'].join('-');

/** The names and contents of a zip made by scripts/zip.mjs. */
function unzipped(buffer) {
  const files = new Map();
  for (let at = 0; buffer.readUInt32LE(at) === 0x04034b50; ) {
    const method = buffer.readUInt16LE(at + 8);
    const size = buffer.readUInt32LE(at + 18);
    const nameLength = buffer.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + buffer.readUInt16LE(at + 28);
    const body = buffer.subarray(start, start + size);
    files.set(buffer.toString('utf8', at + 30, at + 30 + nameLength), method === 8 ? inflateRawSync(body) : Buffer.from(body));
    at = start + size;
  }
  return files;
}

const LOG = {
  prompt: PROMPT,
  model: MODEL.id,
  via: MODEL.via,
  route: MODEL.via,
  baseUrl: 'https://api.openai.com/v1/responses',
  apiModel: MODEL.model,
  effort: MODEL.effort,
  servedModel: MODEL.model,
  responseIds: ['resp_1', 'resp_2'],
  harness: { name: 'vectorbench-harness', version: 3 },
  askedAt: '2026-12-05T10:00:00.000Z',
  seconds: 300,
  replies: 9,
  views: 4,
  ended: 'submitted',
  outcome: 'drawn',
  usage: { input: 1000, cached: 0, output: 2000, cost: 1.5, costIs: 'estimated', secret: 'not copied' },
};
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>\n';

test('the record says what was asked of whom, and which run it was', () => {
  const made = record({ log: LOG, svg: Buffer.from(SVG), version: '3.1.0', listed: true, env: { GITHUB_REPOSITORY: 'someone/vectorbench-runs', GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1' }, source: { ref: `${SOURCE}/${WORKFLOW}@refs/tags/v3.1.0`, sha: 'a'.repeat(40) } });
  assert.deepEqual(made.model, { id: MODEL.id, via: 'openai', apiModel: MODEL.model, effort: MODEL.effort, listed: true });
  assert.equal(made.svgSha256, sha256(SVG));
  assert.deepEqual(made.responseIds, ['resp_1', 'resp_2']);
  assert.deepEqual(made.github, { repository: 'someone/vectorbench-runs', runId: '77', runAttempt: '1', workflow: `${SOURCE}/${WORKFLOW}@refs/tags/v3.1.0`, commit: 'a'.repeat(40) });
  assert.equal(made.usage.secret, undefined);
  // An answer that wasn't a drawing is recorded too, with nothing to hash.
  assert.equal(record({ log: { ...LOG, outcome: 'invalid' }, svg: null, version: '3.1.0' }).svgSha256, null);
});

test('the workflow is told the prompts in the benchmark’s order, and refuses what it does not know', () => {
  assert.equal(plan({ model: MODEL.id, prompts: '' }), `prompts=${JSON.stringify(prompts.map((p) => p.id))}`);
  assert.equal(plan({ model: MODEL.id, prompts: `${prompts[2].id}, ${prompts[0].id}` }), `prompts=${JSON.stringify([prompts[0].id, prompts[2].id])}`);
  assert.throws(() => plan({ model: MODEL.id, prompts: 'no-such-prompt' }), /There is no prompt/);
  assert.throws(() => plan({ model: 'x"; rm -rf', prompts: '' }), /can't be a model id/);
});

test('the partner’s workflow only calls ours, at the tag of this version, with the keys by name', () => {
  const file = callerWorkflow('3.1.0');
  assert.match(file, new RegExp(`uses: ${SOURCE}/${WORKFLOW.replaceAll('.', '\\.')}@v3\\.1\\.0\\n`));
  assert.match(file, /id-token: write\n\s+attestations: write/);
  assert.doesNotMatch(file, /secrets: inherit/);
  assert.equal(CALLER, '.github/workflows/vectorbench.yml');
  // Ours reads no caller-set variables, and takes its code from its own commit.
  const ours = readFileSync(new URL(`../${WORKFLOW}`, import.meta.url), 'utf8');
  assert.doesNotMatch(ours, /\$\{\{\s*vars\./);
  assert.doesNotMatch(ours, /actions\/cache|cache: npm/);
  assert.match(ours, /ref: \$\{\{ steps\.self\.outputs\.sha \}\}/);
  // Inputs reach a script as environment variables, never pasted into it.
  for (const block of ours.split(/\n\s+run: /).slice(1)) assert.doesNotMatch(block.split(/\n\s*\n|\n {6}- /)[0], /\$\{\{/);
});

test('the zip holds each signed drawing with its record and signature, and leaves out what was not drawn', () => {
  const folder = mkdtempSync(join(tmpdir(), 'vb-pack-'));
  for (const [prompt, drawn] of [[prompts[0].id, true], [prompts[1].id, false]]) {
    mkdirSync(join(folder, `drawing-${prompt}`));
    if (drawn) writeFileSync(join(folder, `drawing-${prompt}`, `${prompt}.svg`), SVG);
    writeFileSync(join(folder, `drawing-${prompt}`, `${prompt}.run.json`), '{}');
    writeFileSync(join(folder, `drawing-${prompt}`, `${prompt}.sigstore.json`), '{"bundle":1}');
  }
  const packed = pack(folder);
  assert.deepEqual(packed.drawn, [prompts[0].id]);
  assert.deepEqual(packed.failed, [prompts[1].id]);
  assert.deepEqual([...unzipped(packed.zip).keys()], [`drawings/${prompts[0].id}.svg`, `runs/${prompts[0].id}.json`, `attestations/${prompts[0].id}.sigstore.json`]);
  assert.equal(unzipped(packed.zip).get(`drawings/${prompts[0].id}.svg`).toString(), SVG);
});

test('draw is a signed run on GitHub unless told --local, and says what it will do first', () => {
  const run = draw(['--model', MODEL.id, '--prompt', PROMPT, '--dry-run'], { OPENAI_API_KEY: 'x', GH_BIN: '/nowhere/gh' });
  assert.match(run.stdout, /1 prompt, drawn on GitHub and signed/);
  assert.match(run.stderr, /The GitHub CLI/);
  assert.match(run.stderr, /vectorbench draw --model gpt-6\.2-astra --local/);
  assert.match(run.stdout, new RegExp(`calls ${SOURCE}@v${pkg.version.replaceAll('.', '\\.')}`));
  assert.match(run.stdout, /encrypted secret/);
  assert.match(draw(['--model', MODEL.id, '--codex', '--dry-run']).stderr, /--codex is for a run on this machine: add --local/);
  assert.match(draw(['--collect', 'abc']).stderr, /--collect takes the run's number/);
});

/** A stand-in for `gh`: logs each call (and what it was fed), and plays a run that draws one prompt. */
function fakeGh(folder, { repoExists = true } = {}) {
  const bin = join(folder, 'gh.mjs');
  const calls = join(folder, 'calls.jsonl');
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
let input = '';
try { if (!process.stdin.isTTY) input = readFileSync(0, 'utf8'); } catch {}
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, input }) + '\\n');
const is = (...head) => head.every((word, i) => args[i] === word);
const out = (text) => { process.stdout.write(text + '\\n'); process.exit(0); };
if (is('--version')) out('gh version 2.106.0');
if (is('auth', 'status')) out('ok');
if (is('api', 'user')) out('someone');
if (is('repo', 'view')) ${repoExists ? "out('PUBLIC')" : 'process.exit(1)'};
if (is('repo', 'create')) out('made');
if (is('api') && args[1].includes('/contents/') && !args.includes('-X')) process.exit(1);
if (is('api', '-X', 'PUT')) out('{}');
if (is('secret')) out('');
if (is('workflow', 'run')) out('');
if (is('run', 'list')) out(JSON.stringify([{ databaseId: 4242, createdAt: new Date().toISOString() }]));
if (is('run', 'watch')) out('done');
if (is('run', 'view')) out(JSON.stringify({ status: 'completed', conclusion: 'success', displayTitle: ${JSON.stringify(MODEL.id)} }));
if (is('run', 'download')) {
  const dir = join(args[args.indexOf('--dir') + 1], 'drawing-${PROMPT}');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '${PROMPT}.svg'), ${JSON.stringify(SVG)});
  writeFileSync(join(dir, '${PROMPT}.run.json'), '{"vectorbench":1}');
  writeFileSync(join(dir, '${PROMPT}.sigstore.json'), '{}');
  out('');
}
process.exit(1);
`,
  );
  chmodSync(bin, 0o755);
  return { bin, calls: () => readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) };
}

test('a signed run: the key goes to GitHub on standard input, is deleted afterwards, and the zip is left', () => {
  const folder = mkdtempSync(join(tmpdir(), 'vb-run-'));
  const gh = fakeGh(folder, { repoExists: false });
  const run = draw(['--model', MODEL.id, '--prompt', PROMPT, '--yes'], { OPENAI_API_KEY: PRETEND_KEY, GH_BIN: gh.bin }, folder);
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const calls = gh.calls();
  const called = (...head) => calls.find(({ args }) => head.every((word, i) => args[i] === word));

  assert.deepEqual(called('repo', 'create').args.slice(0, 4), ['repo', 'create', `someone/vectorbench-runs`, '--public']);
  const put = called('api', '-X', 'PUT').args;
  assert.equal(put[3], `repos/someone/vectorbench-runs/contents/${CALLER}`);
  assert.equal(Buffer.from(put.find((arg) => arg.startsWith('content=')).slice(8), 'base64').toString(), callerWorkflow(pkg.version));

  // The key is never an argument, where the process list would show it.
  const stored = called('secret', 'set');
  assert.deepEqual(stored.args, ['secret', 'set', 'OPENAI_API_KEY', '--repo', 'someone/vectorbench-runs']);
  assert.equal(stored.input, PRETEND_KEY);
  for (const { args } of calls) assert.ok(!args.join(' ').includes(PRETEND_KEY));
  assert.ok(!(run.stdout + run.stderr).includes(PRETEND_KEY));
  assert.ok(calls.findIndex(({ args }) => args[0] === 'secret' && args[1] === 'delete') > calls.findIndex(({ args }) => args[0] === 'run' && args[1] === 'watch'));

  assert.deepEqual(called('workflow', 'run').args, ['workflow', 'run', 'vectorbench.yml', '--repo', 'someone/vectorbench-runs', '-f', `model=${MODEL.id}`, '-f', `prompts=${PROMPT}`]);
  const zipFile = join(folder, 'vectorbench-drawings', MODEL.id, 'vectorbench-verified.zip');
  assert.ok(existsSync(zipFile));
  assert.deepEqual([...unzipped(readFileSync(zipFile)).keys()], [`drawings/${PROMPT}.svg`, `runs/${PROMPT}.json`, `attestations/${PROMPT}.sigstore.json`]);
  assert.match(run.stdout, /1 drawn and signed/);
  assert.match(run.stdout, /https:\/\/github\.com\/someone\/vectorbench-runs\/actions\/runs\/4242/);
});

test('without --yes and with nobody to ask, nothing is done', () => {
  const folder = mkdtempSync(join(tmpdir(), 'vb-run-'));
  const gh = fakeGh(folder);
  const run = draw(['--model', MODEL.id, '--prompt', PROMPT], { OPENAI_API_KEY: 'x', GH_BIN: gh.bin }, folder);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Add --yes/);
  assert.ok(!gh.calls().some(({ args }) => args[0] === 'secret' || args[0] === 'workflow'));
});

/* What the site makes of it --------------------------------------------- */

const digest = async (text) => sha256(text);
const RECORD = JSON.stringify(record({ log: LOG, svg: Buffer.from(SVG), version: '3.1.0', listed: true, env: { GITHUB_REPOSITORY: 'someone/vectorbench-runs', GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1' } }));
const SIGNER = { workflow: `https://github.com/${SOURCE}/${WORKFLOW}@refs/tags/v3.1.0`, commit: 'a'.repeat(40), repository: 'someone/vectorbench-runs', run: 'https://github.com/someone/vectorbench-runs/actions/runs/77/attempts/1' };
const sent = (over = {}) => ({ model: MODEL.id, prompt: PROMPT, svg: SVG, record: RECORD, attestation: { bundle: true }, ...over });
const refused = (data, verify = async () => SIGNER) => assert.rejects(readSigned(data, { verify, digest }), (error) => error instanceof SetupError && error.field === 'attestation');

test('a signed drawing is taken at the model and setting the run asked for', async () => {
  let checked;
  const { effort, proof } = await readSigned(sent(), {
    digest,
    verify: async (asked) => {
      checked = asked;
      return SIGNER;
    },
  });
  assert.equal(effort, MODEL.effort);
  // The signature has to cover both the drawing and the record.
  assert.deepEqual(checked.digests, [sha256(SVG), sha256(RECORD)]);
  assert.equal(proof.run, SIGNER.run);
  assert.equal(proof.apiModel, MODEL.model);
  assert.deepEqual(proof.responseIds, ['resp_1', 'resp_2']);
});

test('a signed drawing is refused when it, its record or its signer is not what it claims', async () => {
  const other = (change) => JSON.stringify({ ...JSON.parse(RECORD), ...change });
  await refused(sent({ svg: SVG.replace('rect', 'circle') })); // edited after signing
  await refused(sent({ model: 'claude-fable-5-2' })); // sent as another model
  await refused(sent({ prompt: prompts[1].id })); // sent as another prompt
  await refused(sent({ record: other({ model: { ...JSON.parse(RECORD).model, listed: false } }) })); // a model described by the caller
  await refused(sent({ record: other({ route: 'codex' }) }));
  await refused(sent({ record: other({ outcome: 'invalid' }) }));
  await refused(sent({ record: other({ vectorbench: 99 }) }));
  await refused(sent({ record: 'not json' }));
  await refused(sent({ attestation: undefined }));
  await refused(sent({ record: undefined }));
  // The signature check itself says no (worker/attest.js).
  await refused(sent(), async () => {
    throw Object.assign(new Error('not signed by our workflow'), { name: 'AttestError' });
  });
  // Signed in one repository, recorded in another.
  await refused(sent(), async () => ({ ...SIGNER, repository: 'someone-else/vectorbench-runs' }));
});
