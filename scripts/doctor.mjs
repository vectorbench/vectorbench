// What a drawing run needs on this machine, and what to do about each thing
// that is missing. scripts/partner.mjs checks before it draws; on its own:
//
//   vectorbench doctor        (or: node scripts/doctor.mjs)
//
// Nothing here asks a model anything or costs anything.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { KEYS } from '../harness/adapters/index.mjs';
import { IMAGE } from '../harness/sandbox.mjs';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
/** Run from an installed package (npx vectorbench) rather than a clone of the repository. */
export const INSTALLED = !existsSync(join(ROOT, '.git'));
/** The oldest Node.js that runs everything here without a flag (node:sqlite, zlib.crc32). */
export const NODE = [22, 13];

/** Whose API can answer: what --via takes. */
export const PROVIDERS = ['anthropic', 'openai', 'gemini', 'xai', 'openrouter'];

export const CHROMES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

export const works = (command, args) => spawnSync(command, args, { stdio: 'ignore' }).status === 0;

/** Where Chrome or Chromium is, or undefined. CHROME_PATH wins. */
export const findChrome = () => {
  const chrome = process.env.CHROME_PATH || CHROMES.find((path) => existsSync(path));
  return chrome && existsSync(chrome) ? chrome : undefined;
};

/** .env beside where the command was typed, then the repository's own; neither replaces what is already set. */
export function loadEnv() {
  for (const dir of new Set([process.cwd(), ROOT])) {
    try {
      process.loadEnvFile(join(dir, '.env'));
    } catch {}
  }
}

const nodeOk = () => {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > NODE[0] || (major === NODE[0] && minor >= NODE[1]);
};

const hasDependencies = () => {
  try {
    import.meta.resolve('playwright-core');
    return true;
  } catch {
    return false;
  }
};

/** What every run needs, whichever model: [{ name, ok, fix }]. */
export function machine() {
  return [
    { name: `Node.js ${NODE.join('.')} or later`, ok: nodeOk(), fix: `This is ${process.versions.node}: install a newer one from https://nodejs.org.` },
    { name: 'Docker, installed and running', ok: works('docker', ['info']), fix: 'Each drawing is made in a container with no network. Install Docker (https://docs.docker.com/get-docker/) and start it; on Linux, your user needs to run it without sudo.' },
    { name: 'Chrome or Chromium', ok: Boolean(findChrome()), fix: 'It checks each drawing renders. Install one, or set CHROME_PATH if it is somewhere unusual.' },
    { name: 'The dependencies', ok: hasDependencies(), fix: 'Run `npm ci` in the repository first.' },
  ];
}

/** How a model can be asked here: [{ name, ok, fix }]. One of them is enough. */
export function routes() {
  return [
    { name: 'Claude Code (Claude models, on your Claude plan)', ok: works('claude', ['--version']), fix: 'Install it and sign in, or use ANTHROPIC_API_KEY with --api.' },
    { name: 'The Codex CLI (OpenAI models, on your ChatGPT plan: used when OPENAI_API_KEY is not set, or with --codex)', ok: works(process.env.CODEX_BIN || 'codex', ['--version']), fix: 'Install it and sign in, or use OPENAI_API_KEY.' },
    { name: 'Grok Build (xAI models, on your Grok plan: used when XAI_API_KEY is not set, or with --grok-build)', ok: works(process.env.GROK_BIN || 'grok', ['--version']), fix: 'Install it and sign in, or use XAI_API_KEY.' },
    ...PROVIDERS.map((provider) => [provider, KEYS[provider]]).map(([provider, key]) => ({ name: `${key} (${provider}'s API)`, ok: Boolean(process.env[key]), fix: `Set it in the environment or in a .env file here, to draw through ${provider}'s API.` })),
  ];
}

/** What is missing to draw with `model` over `route` ('Claude Code' | 'Codex' | 'Grok Build' | 'API'): lines to print. */
export function check({ model, route }) {
  const missing = machine()
    .filter((item) => !item.ok)
    .map((item) => `${item.name}. ${item.fix}`);
  if (route === 'Claude Code' && !works('claude', ['--version'])) missing.push('Claude Code, installed and signed in (or pass --api to use ANTHROPIC_API_KEY).');
  if (route === 'Codex' && !works(process.env.CODEX_BIN || 'codex', ['--version'])) missing.push('The Codex CLI, installed and signed in.');
  if (route === 'Grok Build' && !works(process.env.GROK_BIN || 'grok', ['--version'])) missing.push('Grok Build, installed and signed in.');
  if (route === 'API' && !process.env[KEYS[model.via]]) missing.push(`${KEYS[model.via]}, in the environment or in a .env file here${model.via === 'openai' ? ' (or install the Codex CLI and sign in, to use your ChatGPT plan)' : model.via === 'xai' ? ' (or install Grok Build and sign in, to use your Grok plan)' : ''}.`);
  return missing;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  loadEnv();
  const mark = (ok) => (ok ? 'ok     ' : 'missing');
  const needs = machine();
  console.log('To draw at all:');
  for (const item of needs) console.log(`  ${mark(item.ok)}  ${item.name}${item.ok ? '' : `\n           ${item.fix}`}`);
  const ways = routes();
  console.log('\nTo ask a model (one of these is enough):');
  for (const item of ways) console.log(`  ${mark(item.ok)}  ${item.name}`);
  const built = works('docker', ['image', 'inspect', IMAGE]);
  console.log(`\nThe sandbox image ${IMAGE} is ${built ? 'built' : 'not built yet: the first drawing run builds it, which takes a few minutes'}.`);
  const ready = needs.every((item) => item.ok) && ways.some((item) => item.ok);
  console.log(ready ? '\nReady to draw.' : `\nNot ready yet: ${[...needs.filter((item) => !item.ok).map((item) => item.name), ...(ways.some((item) => item.ok) ? [] : ['a way to ask a model'])].join('; ')}.`);
  process.exit(ready ? 0 : 1);
}
