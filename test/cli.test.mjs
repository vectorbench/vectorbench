// The `vectorbench` command (bin/vectorbench.mjs) and what the npm package carries.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { criteria, prompts } from '../bench.config.mjs';
import { HARNESS } from '../harness/request.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/vectorbench.mjs', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const cli = (args, env = {}) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

test('the package version starts with the harness version, so a new harness is a new major', () => {
  assert.equal(Number(pkg.version.split('.')[0]), HARNESS.version);
  assert.equal(pkg.bin.vectorbench, 'bin/vectorbench.mjs');
});

test('the package carries every file a drawing run loads, and no more than it lists', () => {
  // What `vectorbench draw` imports, straight or through the harness it starts.
  const needed = ['bin/vectorbench.mjs', 'bench.config.mjs', 'scripts/partner.mjs', 'scripts/verified.mjs', 'scripts/harness.mjs', 'scripts/doctor.mjs', 'scripts/zip.mjs', 'scripts/sheet.mjs', 'harness/loop.mjs', 'harness/sandbox.mjs', 'harness/adapters/index.mjs', 'harness/box/tools.py', 'harness/Dockerfile', 'worker/svg.js', 'src/model-apis.js'];
  const covered = (path) => pkg.files.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : entry.includes('*') ? new RegExp(`^${entry.replaceAll('.', '\\.').replaceAll('*', '[^/]*')}$`).test(path) : path === entry));
  for (const path of needed) {
    assert.ok(existsSync(`${ROOT}${path}`), `${path} exists`);
    assert.ok(covered(path), `${path} is in "files"`);
  }
  // npx installs dependencies only: the renderer has to be one of them.
  assert.ok(pkg.dependencies['playwright-core']);
  assert.equal(pkg.private, undefined);
});

test('help, version and the prompt list', () => {
  assert.match(cli([]).stdout, /vectorbench draw --model <id>/);
  assert.equal(cli(['--version']).stdout.trim(), pkg.version);
  const listed = cli(['prompts']).stdout.trim().split('\n');
  assert.deepEqual(listed.map((line) => line.split(/\s+/)[0]), prompts.map((p) => p.id));
  assert.deepEqual(cli(['criteria']).stdout.trim().split('\n').map((line) => line.split(/\s+/)[0]), criteria.map((c) => c.id));
  const unknown = cli(['paint']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /There is no "paint" command/);
});

test('draw is the partner run, and its examples name the command it was called by', () => {
  const run = cli(['draw', '--local', '--model', 'gpt-6.2-astra', '--prompt', prompts[0].id, '--dry-run'], { OPENAI_API_KEY: 'x' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /billed to your OPENAI_API_KEY/);
  assert.match(run.stdout, /1 runs to make/);
  assert.match(cli(['draw']).stderr, /Name one model: vectorbench draw --model <id>[^]*--dry-run/);
});

test('draw lists its options, and refuses one it does not have rather than dropping it', () => {
  const help = cli(['draw', '--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--grok-build[^]*--concurrency <n>/);
  const typo = cli(['draw', '--model', 'gpt-6.2-astra', '--promt', 'chessboard', '--dry-run']);
  assert.equal(typo.status, 1);
  assert.match(typo.stderr, /There is no --promt option/);
  assert.match(cli(['draw', '--model', 'gpt-6.2-astra', '--out', '--dry-run']).stderr, /--out takes a value/);
  assert.match(cli(['draw', '--model', 'gpt-6.2-astra', '--concurrency', 'two', '--dry-run']).stderr, /whole number/);
  const equals = cli(['draw', '--local', '--model=gpt-6.2-astra', `--prompt=${prompts[0].id}`, '--dry-run'], { OPENAI_API_KEY: 'x' });
  assert.equal(equals.status, 0, equals.stderr);
  assert.match(equals.stdout, /1 runs to make/);
});

test('everything a shipped script loads from this repository is shipped too', () => {
  const covered = (path) => pkg.files.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : entry.includes('*') ? new RegExp(`^${entry.replaceAll('.', '\\.').replaceAll('*', '[^/]*')}$`).test(path) : path === entry));
  const seen = new Set();
  const visit = (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    assert.ok(covered(path), `${path} is loaded by the package and is in "files"`);
    const source = readFileSync(`${ROOT}${path}`, 'utf8');
    // Imports, and scripts started by path.
    const named = [...source.matchAll(/(?:from\s+|import\(\s*)'(\.{1,2}\/[^']+)'/g)].map((m) => new URL(m[1], `file:///${path}`).pathname.slice(1));
    const started = [...source.matchAll(/'(scripts\/[\w-]+\.mjs)'/g)].map((m) => m[1]).filter((file) => file !== 'scripts/dev.mjs');
    for (const file of [...named, ...started]) visit(file);
  };
  for (const start of ['bin/vectorbench.mjs', 'scripts/partner.mjs', 'scripts/doctor.mjs']) visit(start);
  assert.ok(seen.has('scripts/sheet.mjs'));
});

test('doctor names what a run needs and how each model could be asked', () => {
  const run = cli(['doctor'], { CHROME_PATH: '/nowhere/chrome' });
  assert.match(run.stdout, /To draw at all:/);
  assert.match(run.stdout, /missing\s+Chrome or Chromium\n\s+It checks each drawing renders/);
  assert.match(run.stdout, /OPENAI_API_KEY \(openai's API\)/);
  assert.equal(run.status, 1);
  assert.match(run.stdout, /Not ready yet: .*Chrome or Chromium/);
});
