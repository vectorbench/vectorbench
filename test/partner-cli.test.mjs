// `npm run partner` (scripts/partner.mjs): what it would ask, for a model we
// list and for one we don't. Dry runs only, so nothing here needs Docker.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { prompts } from '../bench.config.mjs';

const PARTNER = fileURLToPath(new URL('../scripts/partner.mjs', import.meta.url));
// --local: these are the runs on this machine. The signed runs on GitHub are in test/verified.test.mjs.
const partner = (args, env = {}) => spawnSync(process.execPath, [PARTNER, ...(args.length ? ['--local'] : []), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

test('a listed model is asked every prompt, on the key of its own API', () => {
  const run = partner(['--model', 'gpt-6.2-astra', '--dry-run'], { OPENAI_API_KEY: 'x' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /billed to your OPENAI_API_KEY/);
  assert.match(run.stdout, new RegExp(`${prompts.length} runs to make`));
  for (const { id } of prompts) assert.match(run.stdout, new RegExp(`GPT-6\\.2 Astra\\s+${id}\\n`));
});

test('a model we do not list runs once it says whose API and what effort', () => {
  const bare = partner(['--model', 'nova-9', '--dry-run']);
  assert.equal(bare.status, 1);
  assert.match(bare.stderr, /isn't in bench\.config\.mjs.*--via/s);
  assert.match(partner(['--model', 'nova-9', '--via', 'xai', '--dry-run']).stderr, /--effort/);

  const run = partner(['--model', 'nova-9', '--via', 'xai', '--api-model', 'nova-9-preview', '--effort', 'high', '--name', 'Nova 9', '--prompt', prompts[0].id, '--dry-run'], { XAI_API_KEY: 'x' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Nova 9 \(nova-9-preview, effort high\) on xai's API/);
  assert.match(run.stdout, new RegExp(`1 runs to make[^\\n]*\\n\\s+Nova 9\\s+${prompts[0].id}`));
});

test('a listed model keeps its own route and effort, and an unknown prompt is refused', () => {
  assert.match(partner(['--model', 'gpt-6.2-astra', '--effort', 'low', '--dry-run']).stderr, /leave out --via, --effort/);
  assert.match(partner(['--model', 'gpt-6.2-astra', '--prompt', 'no-such-prompt', '--dry-run']).stderr, /There is no prompt "no-such-prompt"/);
  assert.match(partner([]).stderr, /Name one model/);
});

test('an OpenAI model with no key goes to the ChatGPT plan when Codex is installed, and a key keeps it on the API', () => {
  const onPlan = partner(['--model', 'gpt-6.2-astra', '--prompt', prompts[0].id, '--dry-run'], { OPENAI_API_KEY: '', CODEX_BIN: process.execPath });
  assert.equal(onPlan.status, 0, onPlan.stderr);
  assert.match(onPlan.stdout, /on Codex, on your plan/);
  assert.match(onPlan.stdout, /1 runs to make/);
  const noCodex = partner(['--model', 'gpt-6.2-astra', '--dry-run'], { OPENAI_API_KEY: '', CODEX_BIN: '/nowhere/codex' });
  assert.match(noCodex.stderr, /OPENAI_API_KEY.*or install the Codex CLI/);
  assert.match(partner(['--model', 'gpt-6.2-astra', '--dry-run'], { OPENAI_API_KEY: 'x', CODEX_BIN: process.execPath }).stdout, /billed to your OPENAI_API_KEY/);
});

test('an xAI model with no key goes to the Grok plan when Grok Build is installed', () => {
  const custom = ['--model', 'grok-9', '--via', 'xai', '--effort', 'high', '--prompt', prompts[0].id, '--dry-run'];
  assert.match(partner(custom, { XAI_API_KEY: '', GROK_BIN: process.execPath }).stdout, /on Grok Build, on your plan/);
  assert.match(partner(custom, { XAI_API_KEY: '', GROK_BIN: '/nowhere/grok' }).stderr, /XAI_API_KEY.*or install Grok Build/);
  assert.match(partner(custom, { XAI_API_KEY: 'x', GROK_BIN: process.execPath }).stdout, /billed to your XAI_API_KEY/);
});
