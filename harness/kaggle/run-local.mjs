#!/usr/bin/env node
// Runs one VectorBench Harbor task on this machine the way a Harbor trial
// does, without Harbor: start the task's environment with no network, let an
// "agent" leave /work/drawing.svg, keep it as the artifact, and verify it in a
// separate container with no network, as task.toml asks. For checking the tasks and the verifier before anyone runs
// them on Kaggle; no model is called.
//
//   node harness/kaggle/run-local.mjs pelican-bicycle               the placeholder answer (solution/solve.sh)
//   node harness/kaggle/run-local.mjs pelican-bicycle --svg a.svg   a drawing you have, as if a model made it
//   node harness/kaggle/run-local.mjs pelican-bicycle --empty       no drawing at all (it should fail)
//   node harness/kaggle/run-local.mjs --all                         every task, with the placeholder
//   node harness/kaggle/run-local.mjs --all --model gpt-6.3-astra   every task, replaying that model's live
//                                                                    drawings (drawings/<prompt>/<model>.svg)
//   node harness/kaggle/run-local.mjs chess-knight --tasks harness/kaggle/out/kaggle/harbor-tasks
//                                                                    the tasks publish.mjs made, as uploaded
//
// Needs Docker and the sandbox image (harness/Dockerfile, `docker build
// --network host --build-context site=worker -t vectorbench-sandbox:7 harness/`).
// Each trial lands in harness/kaggle/out/runs/<task>/: artifacts/work/drawing.svg as the
// "agent" left it, and verifier/ with reward.txt, verdict.json, drawing.svg and drawing.png.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build, DEFAULT_OUT } from './build.mjs';
import { ENTRY, SANDBOX, taskName, taskPrompts } from './tasks.mjs';

const RUNS = fileURLToPath(new URL('out/runs/', import.meta.url));
const DRAWINGS = fileURLToPath(new URL('../../drawings/', import.meta.url));

const docker = (args, options = {}) => {
  const done = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (done.status !== 0 && !options.allowFail) throw new Error(`docker ${args.slice(0, 2).join(' ')} failed: ${(done.stderr || done.stdout).trim()}`);
  return done;
};

const start = (tag) => docker(['run', '-d', '--rm', '--init', '--network', 'none', '--cpus', String(SANDBOX.cpus), '--memory', `${SANDBOX.memoryMb}m`, tag, 'sleep', '3600']).stdout.trim();

/**
 * One trial, as task.toml sets it up: the agent's container with no network;
 * the artifact (/work/drawing.svg) kept; then a separate verifier container
 * from the same image, with no network, the artifact copied in at the same
 * path and tests/ at /tests. Returns { task, reward, verdict, submitted, folder }.
 */
export function trial(id, { svg, empty = false, tasks = DEFAULT_OUT } = {}) {
  const task = join(tasks, taskName(id));
  if (!existsSync(task)) {
    // Only ever (re)build the default folder: build() empties the folder it writes to.
    if (tasks !== DEFAULT_OUT) throw new Error(`No task ${taskName(id)} in ${tasks}.`);
    build({ out: tasks });
  }
  const tag = `vectorbench-kaggle/${id}:local`;
  // Host network for the build only, as harness/Dockerfile's own build command uses (apt, pip and npm
  // fetch through it); the trial itself runs with no network.
  docker(['build', '--network', 'host', '-q', '-t', tag, join(task, 'environment')]);
  const folder = join(RUNS, taskName(id));
  rmSync(folder, { recursive: true, force: true });
  const artifact = join(folder, 'artifacts', ENTRY);
  mkdirSync(dirname(artifact), { recursive: true });
  mkdirSync(join(folder, 'verifier'), { recursive: true });

  // The agent's turn. No model here: a drawing is put in place, the
  // placeholder solution is run, or nothing happens.
  let submitted = false;
  const agent = start(tag);
  try {
    if (svg) {
      docker(['cp', resolve(svg), `${agent}:${ENTRY}`]);
      docker(['exec', '-u', 'root', agent, 'chown', 'artist:artist', ENTRY]);
    } else if (!empty) {
      docker(['cp', join(task, 'solution'), `${agent}:/solution`]);
      docker(['exec', agent, 'bash', '/solution/solve.sh']);
    }
    submitted = docker(['exec', agent, 'test', '-e', '/home/artist/.vb/submitted'], { allowFail: true }).status === 0;
    docker(['cp', `${agent}:${ENTRY}`, artifact], { allowFail: true });
  } finally {
    docker(['rm', '-f', agent], { allowFail: true });
  }

  // The verifier's turn, in a fresh container.
  const verifier = start(tag);
  try {
    if (existsSync(artifact)) docker(['cp', artifact, `${verifier}:${ENTRY}`]);
    docker(['exec', '-u', 'root', verifier, 'mkdir', '-p', '/logs/verifier']);
    docker(['cp', join(task, 'tests'), `${verifier}:/tests`]);
    const run = docker(['exec', '-u', 'root', verifier, 'bash', '/tests/test.sh'], { allowFail: true });
    docker(['cp', `${verifier}:/logs/verifier/.`, join(folder, 'verifier')]);
    const reward = Number(readFileSync(join(folder, 'verifier', 'reward.txt'), 'utf8').trim());
    const verdictFile = join(folder, 'verifier', 'verdict.json');
    const verdict = existsSync(verdictFile) ? JSON.parse(readFileSync(verdictFile, 'utf8')) : { reason: (run.stderr || run.stdout).trim() };
    return { task: taskName(id), reward, verdict, submitted, folder };
  } finally {
    docker(['rm', '-f', verifier], { allowFail: true });
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { svg: { type: 'string' }, model: { type: 'string' }, empty: { type: 'boolean' }, all: { type: 'boolean' }, tasks: { type: 'string' } } });
  if (!values.all && positionals.length !== 1) {
    console.error('Usage: node harness/kaggle/run-local.mjs <prompt-id> [--svg FILE | --model ID | --empty]   or   --all [--model ID]');
    process.exit(1);
  }
  try {
    execFileSync('docker', ['image', 'inspect', SANDBOX.image], { stdio: 'ignore' });
  } catch {
    console.error(`No ${SANDBOX.image} image here. Build it: docker build --network host --build-context site=worker -t ${SANDBOX.image} harness/`);
    process.exit(1);
  }
  // --tasks runs folders made elsewhere (publish.mjs's vendored ones, say) as they are.
  const tasks = values.tasks ? resolve(values.tasks) : DEFAULT_OUT;
  if (!values.tasks) build();
  const ids = values.all ? taskPrompts().map((prompt) => prompt.id) : positionals;
  let failed = 0;
  for (const id of ids) {
    const svg = values.svg ?? (values.model ? join(DRAWINGS, id, `${values.model}.svg`) : undefined);
    if (svg && !existsSync(svg)) {
      console.log(`${taskName(id)}  skipped: no ${svg}`);
      continue;
    }
    const { task, reward, verdict, submitted } = trial(id, { svg, empty: values.empty, tasks });
    if (reward !== 1) failed++;
    const notes = reward === 1 ? [`${verdict.kb} KB`, verdict.square && 'square', verdict.animated && 'animated', submitted && 'submitted'].filter(Boolean) : [];
    console.log(`${task}  reward ${reward}  ${verdict.reason}${notes.length ? ` (${notes.join(', ')})` : ''}`);
  }
  if (ids.length > 1) console.log(`${ids.length - failed} of ${ids.length} passed. Files: ${RUNS}`);
}
