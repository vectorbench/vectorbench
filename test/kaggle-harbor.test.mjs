// harness/kaggle/: the drawing step as Harbor tasks, the format Kaggle
// Benchmarks runs. The tasks must ask exactly what the harness asks, of the
// public prompts only, and the verifier must agree with the site's check.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prompts, retiredPrompts } from '../bench.config.mjs';
import { limits, request } from '../harness/request.mjs';
import { build } from '../harness/kaggle/build.mjs';
import { isAnimated, isSquare, judge } from '../harness/kaggle/verify.mjs';
import { SANDBOX, SITE_CONTEXT_LINE, taskFiles, taskName, taskPrompts, taskToml, vendoredEnvironment } from '../harness/kaggle/tasks.mjs';
import { cleanSvg } from '../worker/svg.js';
import { checkMetadata, drawingsMetadata, prepare, scanLabel, scanUploads, tasksMetadata, textOf } from '../harness/kaggle/publish.mjs';

const square = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#123"/></svg>';

test('one task per public prompt, and nothing else', () => {
  assert.deepEqual(taskPrompts().map((p) => p.id), prompts.map((p) => p.id));
  const files = taskPrompts().map((prompt) => Object.values(taskFiles(prompt)).join('\n')).join('\n');
  for (const retired of retiredPrompts) assert.ok(!files.includes(retired.text), `${retired.id} is retired but made into a task`);
});

test('a task sends the request word for word, with the budget the request names', () => {
  for (const prompt of prompts) {
    const files = taskFiles(prompt);
    assert.equal(files['instruction.md'], `${request(prompt.text)}\n`);
    assert.ok(files['instruction.md'].startsWith(`Draw this as an SVG: ${prompt.text}\n`));
    const toml = files['task.toml'];
    assert.match(toml, new RegExp(`^prompt_id = "${prompt.id}"$`, 'm'));
    assert.match(toml, new RegExp(`^timeout_sec = ${limits.minutes * 60}\\.0$`, 'm'), 'agent time is the request\'s minutes');
    assert.match(toml, new RegExp(`^max_replies = ${limits.replies}$`, 'm'));
    assert.match(toml, new RegExp(`^cpus = ${SANDBOX.cpus}$`, 'm'));
    assert.match(toml, new RegExp(`^memory_mb = ${SANDBOX.memoryMb}$`, 'm'));
    assert.match(toml, /^schema_version = "1\.4"$/m);
    assert.match(toml, /^artifacts = \["\/work\/drawing\.svg"\]$/m, 'the drawing is kept as the artifact');
    assert.match(toml, new RegExp(`^name = "vectorbench/${prompt.id}"$`, 'm'));
    assert.equal(toml.match(/^network_mode = "no-network"$/gm)?.length, 2, 'no network for the sandbox or the verifier');
    assert.match(toml, /^environment_mode = "separate"$/m);
    assert.equal(files['environment/Dockerfile'].trim().split('\n').at(-1), `FROM ${SANDBOX.image}`);
  }
  // A prompt with a quote in it still makes valid TOML strings.
  assert.match(taskToml({ id: 'x', text: 'A "quoted" tiger’s face' }), /^prompt = "A \\"quoted\\" tiger’s face"$/m);
});

test('a vendored task carries the sandbox\'s whole build context', () => {
  const files = vendoredEnvironment();
  assert.ok(!files['environment/Dockerfile'].includes(SITE_CONTEXT_LINE));
  assert.ok(files['environment/Dockerfile'].includes('COPY svg.js /opt/vb/svg.js'));
  assert.ok(files['environment/Dockerfile'].includes('COPY box/tools.py box/check.mjs /opt/vb/'));
  for (const name of ['svg.js', 'box/tools.py', 'box/check.mjs', 'box/vb3d.py', 'box/README.md']) assert.ok(files[`environment/${name}`]?.length, name);
});

test('the verifier takes what the site takes, and says why it refuses the rest', () => {
  const good = judge(square, { cleanSvg });
  assert.equal(good.passed, true);
  assert.equal(good.square, true);
  assert.equal(good.animated, false);
  assert.equal(judge(null, { cleanSvg }).passed, false);
  const script = judge('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>', { cleanSvg });
  assert.equal(script.passed, false);
  assert.match(script.reason, /script/);
  assert.equal(judge('<svg viewBox="0 0 10 10"><image href="https://example.com/a.png"/></svg>', { cleanSvg }).passed, false);
  assert.equal(isSquare('<svg viewBox="0 0 1024 768">'), false);
  assert.equal(isSquare('<svg width="10" height="10">'), false);
  assert.equal(isAnimated('<svg><circle><animate attributeName="r"/></circle></svg>'), true);
  assert.equal(isAnimated('<svg><style>@keyframes spin{}</style></svg>'), true);
});

test('build writes every task, with runnable scripts', () => {
  const out = mkdtempSync(join(tmpdir(), 'vb-kaggle-'));
  try {
    const folders = build({ out });
    assert.equal(folders.length, prompts.length);
    assert.deepEqual(readdirSync(out).sort(), prompts.map((p) => taskName(p.id)).sort());
    for (const folder of folders) {
      assert.deepEqual(readdirSync(folder).sort(), ['environment', 'instruction.md', 'solution', 'task.toml', 'tests']);
      for (const script of ['tests/test.sh', 'solution/solve.sh']) assert.ok(statSync(join(folder, script)).mode & 0o100, `${script} is executable`);
      assert.equal(readFileSync(join(folder, 'tests/verify.mjs'), 'utf8'), readFileSync(new URL('../harness/kaggle/verify.mjs', import.meta.url), 'utf8'));
    }
    assert.throws(() => build({ out, only: 'no-such-prompt' }), /no public prompt/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the Kaggle datasets\' metadata fits Kaggle\'s rules and says where the ranking comes from', () => {
  for (const meta of [tasksMetadata(), drawingsMetadata('---\nlicense: cc0-1.0\n---\n\n# VectorBench drawings\n\nText.\n')]) {
    assert.equal(checkMetadata(meta), meta);
    assert.match(meta.description, /ranks nothing/);
    assert.match(meta.description, /only by blind votes/);
  }
  assert.equal(tasksMetadata('someone').id, 'someone/vectorbench-harbor-tasks');
  assert.deepEqual(tasksMetadata().licenses, [{ name: 'CC-BY-4.0' }]);
  assert.deepEqual(drawingsMetadata('# x').licenses, [{ name: 'CC0-1.0' }]);
  assert.ok(!drawingsMetadata('---\nlicense: cc0-1.0\n---\n\n# Card\n').description.includes('license: cc0-1.0'), 'the Hugging Face front matter is left out');
  for (const prompt of prompts) assert.ok(tasksMetadata().description.includes(`\`${prompt.id}\`: ${prompt.text}`));
  const good = tasksMetadata();
  assert.throws(() => checkMetadata({ ...good, title: 'Short' }), /title/);
  assert.throws(() => checkMetadata({ ...good, subtitle: 'too short' }), /subtitle/);
  assert.throws(() => checkMetadata({ ...good, id: 'Vector Bench/x' }), /id/);
});

test('prepare writes both upload folders, the tasks carrying their own build context', () => {
  const root = mkdtempSync(join(tmpdir(), 'vb-kaggle-'));
  try {
    const drawings = join(root, 'dataset');
    mkdirSync(join(drawings, 'svg', 'chess-knight'), { recursive: true });
    mkdirSync(join(drawings, '.git'), { recursive: true });
    writeFileSync(join(drawings, 'drawings.jsonl'), '{}\n');
    writeFileSync(join(drawings, 'README.md'), '---\nlicense: cc0-1.0\n---\n\n# VectorBench drawings\n');
    writeFileSync(join(drawings, 'svg', 'chess-knight', 'm.svg'), square);
    const out = join(root, 'out');
    const folders = prepare({ owner: 'vectorbench', drawings, out });
    const tasks = JSON.parse(readFileSync(join(folders.tasks, 'dataset-metadata.json'), 'utf8'));
    assert.equal(tasks.id, 'vectorbench/vectorbench-harbor-tasks');
    assert.equal(readdirSync(folders.tasks).filter((name) => name.startsWith('vectorbench-')).length, prompts.length);
    assert.ok(readFileSync(join(folders.tasks, taskName('chess-knight'), 'environment/Dockerfile'), 'utf8').includes('COPY svg.js /opt/vb/svg.js'), 'vendored by default');
    assert.equal(JSON.parse(readFileSync(join(folders.drawings, 'dataset-metadata.json'), 'utf8')).id, 'vectorbench/vectorbench-drawings');
    assert.ok(existsSync(join(folders.drawings, 'svg', 'chess-knight', 'm.svg')));
    assert.ok(!existsSync(join(folders.drawings, '.git')), 'a clone\'s .git is not uploaded');
    assert.equal(prepare({ drawings: join(root, 'none'), out }).drawings, undefined, 'no export, no drawings folder');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The export's scan lives in the private repository only.
const exportTools = new URL('../scripts/export-public.mjs', import.meta.url);
test('nothing held out, secret or private reaches an upload folder', { skip: !existsSync(exportTools) && 'no export tooling here' }, async () => {
  const tools = await import(exportTools.href);
  const heldOut = await tools.workingTreeHeldOut();
  const root = mkdtempSync(join(tmpdir(), 'vb-kaggle-'));
  try {
    const drawings = join(root, 'dataset');
    mkdirSync(join(drawings, 'svg', 'bonsai'), { recursive: true });
    writeFileSync(join(drawings, 'drawings.jsonl'), '{}\n');
    writeFileSync(join(drawings, 'README.md'), '---\nlicense: cc0-1.0\n---\n\n# VectorBench drawings\n\nQuestions: admin@vectorbench.ai\n');
    writeFileSync(join(drawings, 'svg', 'bonsai', 'm.svg'), square);
    const folders = prepare({ drawings, out: join(root, 'out') });
    const clean = await scanUploads(folders, { tools });
    assert.deepEqual(clean.findings, [], 'the tasks and a card naming the public address pass');
    assert.ok(clean.files > prompts.length * 5);
    if (heldOut.length) {
      // Plant one held-out string (read at run time, never written here) and the scan must find it.
      writeFileSync(join(folders.tasks, taskName('bonsai'), 'notes.md'), `x ${heldOut[0]} x\n`);
      const caught = await scanUploads(folders, { tools });
      assert.ok(caught.findings.some((f) => f.rule === 'held-out-prompt' && f.file.endsWith('/notes.md')));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('vendored files are scanned under their public names, metadata by its values', () => {
  assert.equal(scanLabel('vectorbench-bonsai/environment/Dockerfile'), 'public/harness/Dockerfile');
  assert.equal(scanLabel('vectorbench-bonsai/environment/box/tools.py'), 'public/harness/box/tools.py');
  assert.equal(scanLabel('vectorbench-bonsai/environment/svg.js'), 'public/worker/svg.js');
  assert.equal(scanLabel('vectorbench-bonsai/instruction.md'), 'kaggle/harbor-tasks/vectorbench-bonsai/instruction.md');
  const description = ['a', 'admin@vectorbench.ai'].join('\n'); // in JSON the escape runs into the address: n + admin
  assert.equal(textOf('dataset-metadata.json', Buffer.from(JSON.stringify({ description }))), description);
});

// The whole trial in Docker (a few seconds a task): VB_DOCKER=1 npm test.
const haveImage = () => {
  try {
    execFileSync('docker', ['image', 'inspect', SANDBOX.image], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
test('a task runs end to end in the sandbox image', { skip: process.env.VB_DOCKER !== '1' ? 'set VB_DOCKER=1 to run tasks in Docker' : !haveImage() && `no ${SANDBOX.image} image` }, async () => {
  const { trial } = await import('../harness/kaggle/run-local.mjs');
  const out = mkdtempSync(join(tmpdir(), 'vb-kaggle-'));
  try {
    build({ out, only: 'chess-knight' });
    assert.equal(trial('chess-knight', { tasks: out }).reward, 1, 'the placeholder answer passes');
    const empty = trial('chess-knight', { tasks: out, empty: true });
    assert.equal(empty.reward, 0, 'no drawing fails');
    assert.match(empty.verdict.reason, /no \/work\/drawing\.svg/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
