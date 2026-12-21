// VectorBench's drawing step as tasks in Harbor format, the format Kaggle
// Benchmarks runs (https://www.kaggle.com/benchmarks/build): one task per
// public prompt in bench.config.mjs, each a folder of
//
//   instruction.md         what the model is sent: harness/request.mjs `request`, word for word
//   task.toml              the budget and the sandbox's size, from harness/request.mjs `limits`
//   environment/Dockerfile the sandbox every model draws in (harness/Dockerfile)
//   tests/test.sh          the verifier: does /work/drawing.svg pass the site's check and render?
//   tests/verify.mjs       (it runs this)
//   solution/solve.sh      a placeholder answer, so the task can be run end to end with no model
//
// Only `prompts` is read: retired prompts and the held-out prompts are never
// made into tasks. A task passes or fails; which drawing is better is left to
// blind votes.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prompts } from '../../bench.config.mjs';
import { HARNESS, limits, request } from '../request.mjs';
import { IMAGE } from '../sandbox.mjs';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const root = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

/** The sandbox's size (harness/sandbox.mjs runs every drawing with these). */
export const SANDBOX = { image: IMAGE, cpus: 2, memoryMb: 4096, storageMb: 10240 };

/** Where a model's entry is, in the sandbox and in the request. */
export const ENTRY = '/work/drawing.svg';

/** A task's name in a Harbor dataset. */
export const taskName = (id) => `vectorbench-${id}`;

/** The prompts that become tasks: the public ones, nothing else. */
export const taskPrompts = () => prompts.map(({ id, text }) => ({ id, text }));

/** TOML basic string. */
const toml = (value) => JSON.stringify(String(value));

/**
 * task.toml, in Harbor's task schema 1.4 (docs.harborframework.com,
 * tasks/configuration). Kaggle calls its own APIs and schemas "actively
 * evolving", so check this against the Harbor version Kaggle runs. The
 * VectorBench-only keys sit under [metadata], which Harbor leaves free-form.
 */
export function taskToml(prompt, { budget = limits } = {}) {
  return `schema_version = "1.4"
# Kept after the agent's turn: Harbor copies it to <trial>/artifacts/work/drawing.svg
# and into the verifier's container at the same path.
artifacts = [${toml(ENTRY)}]

[task]
name = ${toml(`vectorbench/${prompt.id}`)}
version = "1.0.0"
description = ${toml(`Draw this as an SVG: ${prompt.text}`)}
keywords = ["svg", "drawing", "arena", "vectorbench"]

[metadata]
author_name = "VectorBench"
author_email = "admin@vectorbench.ai"
category = "svg-drawing"
prompt_id = ${toml(prompt.id)}
prompt = ${toml(prompt.text)}
harness = ${toml(HARNESS.name)}
harness_version = ${HARNESS.version}
sandbox_image = ${toml(SANDBOX.image)}
# What the request promises the model, which only an agent running
# VectorBench's own loop (harness/loop.mjs) enforces: replies, and how long
# one command may run. The time budget is agent.timeout_sec below.
max_replies = ${budget.replies}
command_seconds = ${budget.commandSeconds}
output_chars = ${budget.outputChars}
# Passing only means the site would accept it and it renders. The ranking
# comes from blind votes between passing drawings.
scoring = "pass-fail, then human pairwise votes"

[agent]
# ${budget.minutes} minutes, as the request says.
timeout_sec = ${(budget.minutes * 60).toFixed(1)}

[verifier]
timeout_sec = 300.0
# A fresh container from the same image, with only the drawing copied in.
environment_mode = "separate"
network_mode = "no-network"

[environment]
build_timeout_sec = 1800.0
cpus = ${SANDBOX.cpus}
memory_mb = ${SANDBOX.memoryMb}
storage_mb = ${SANDBOX.storageMb}
gpus = 0
# The sandbox has no network ("You have one tool, bash, in a Linux sandbox
# with no network"). An agent whose loop runs outside the box (VectorBench's,
# terminus-2) needs none; one installed in the box (claude-code, codex) needs
# an allowlist to its model API instead, which the request doesn't describe.
network_mode = "no-network"
`;
}

/** environment/Dockerfile when the sandbox image is already built (or pulled) where the task runs. */
export const baseDockerfile = (image = SANDBOX.image) => `# The VectorBench sandbox, the same image for every model: harness/Dockerfile.
# Built from the repository with
#   docker build --network host --build-context site=worker -t ${SANDBOX.image} harness/
FROM ${image}
`;

/** The line in harness/Dockerfile that brings in the site's check from another build context. */
export const SITE_CONTEXT_LINE = 'COPY --from=site svg.js /opt/vb/svg.js';

/**
 * The sandbox's whole build context, for a task that has to build its own
 * image (a runner that can't use ours): harness/Dockerfile with the site's
 * check copied in beside it, since a task's environment is one folder.
 */
export function vendoredEnvironment() {
  const dockerfile = readFileSync(here('../Dockerfile'), 'utf8');
  if (!dockerfile.includes(SITE_CONTEXT_LINE)) throw new Error(`harness/Dockerfile no longer has "${SITE_CONTEXT_LINE}"; update vendoredEnvironment.`);
  return {
    'environment/Dockerfile': dockerfile.replace(SITE_CONTEXT_LINE, 'COPY svg.js /opt/vb/svg.js'),
    'environment/svg.js': readFileSync(root('worker/svg.js'), 'utf8'),
    ...Object.fromEntries(['tools.py', 'check.mjs', 'vb3d.py', 'README.md'].map((name) => [`environment/box/${name}`, readFileSync(here(`../box/${name}`), 'utf8')])),
  };
}

export const testScript = () => `#!/bin/bash
# Harbor runs this after the agent's turn, with no network. It writes
# /logs/verifier/reward.txt (1 pass, 0 fail) and keeps the drawing beside it.
mkdir -p /logs/verifier
node /tests/verify.mjs ${ENTRY} /logs/verifier
status=$?
# A crash in the check is a failed task, not a missing reward.
[ -s /logs/verifier/reward.txt ] || echo 0 > /logs/verifier/reward.txt
exit $status
`;

/** The reference "answer": a placeholder that passes the check, so the task can be run end to end with no model. It is not a drawing of the prompt. */
export const solveScript = (prompt) => `#!/bin/bash
# Not a drawing of the prompt: a placeholder that passes the verifier, for
# checking the task runs (harbor run -a oracle). Models are judged by votes.
cat > ${ENTRY} <<'SVG'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b4a7a"/><stop offset="1" stop-color="#f0b46a"/></linearGradient></defs>
  <rect width="1024" height="1024" fill="url(#sky)"/>
  <circle cx="512" cy="600" r="180" fill="#fff3d6"/>
  <text x="512" y="900" font-family="sans-serif" font-size="40" text-anchor="middle" fill="#1d2433">${prompt.id}</text>
</svg>
SVG
submit
`;

/** Every file of one task, as { relative path: contents }. */
export function taskFiles(prompt, { vendor = false, image = SANDBOX.image, budget = limits } = {}) {
  return {
    'instruction.md': `${request(prompt.text, budget)}\n`,
    'task.toml': taskToml(prompt, { budget }),
    ...(vendor ? vendoredEnvironment() : { 'environment/Dockerfile': baseDockerfile(image) }),
    'tests/test.sh': testScript(),
    'tests/verify.mjs': readFileSync(here('verify.mjs'), 'utf8'),
    'solution/solve.sh': solveScript(prompt),
  };
}

/** Files that have to be executable. */
export const EXECUTABLE = new Set(['tests/test.sh', 'solution/solve.sh']);
