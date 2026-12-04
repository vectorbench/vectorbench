// The `vectorbench` command (bin/vectorbench.mjs) and what the npm package carries.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { prompts } from '../bench.config.mjs';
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
  const needed = ['bin/vectorbench.mjs', 'bench.config.mjs', 'scripts/partner.mjs', 'scripts/harness.mjs', 'scripts/doctor.mjs', 'scripts/zip.mjs', 'harness/loop.mjs', 'harness/sandbox.mjs', 'harness/adapters/index.mjs', 'harness/box/tools.py', 'harness/Dockerfile', 'worker/svg.js', 'src/model-apis.js'];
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
  const unknown = cli(['paint']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /There is no "paint" command/);
});

test('draw is the partner run, and its examples name the command it was called by', () => {
  const run = cli(['draw', '--model', 'gpt-6.2-astra', '--prompt', prompts[0].id, '--dry-run'], { OPENAI_API_KEY: 'x' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /billed to your OPENAI_API_KEY/);
  assert.match(run.stdout, /1 runs to make/);
  assert.match(cli(['draw']).stderr, /Name one model: vectorbench draw --model <id>/);
});

test('doctor names what a run needs and how each model could be asked', () => {
  const run = cli(['doctor'], { CHROME_PATH: '/nowhere/chrome' });
  assert.match(run.stdout, /To draw at all:/);
  assert.match(run.stdout, /missing\s+Chrome or Chromium\n\s+It checks each drawing renders/);
  assert.match(run.stdout, /OPENAI_API_KEY \(openai's API\)/);
  assert.equal(run.status, 1);
  assert.match(run.stdout, /Not ready yet: .*Chrome or Chromium/);
});
