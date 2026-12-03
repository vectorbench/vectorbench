// Switches on the bot check (Cloudflare Turnstile) for voting and submissions.
// The Worker turns the check on by itself once it has two secrets,
// TURNSTILE_SITE_KEY and TURNSTILE_SECRET. This script:
//   1. creates the Turnstile widget `vectorbench`, or reuses it if it exists,
//      and makes sure it covers our three hostnames
//   2. checks that the widget's secret is accepted by Turnstile
//   3. stores both values as secrets on the production Worker, and
//      Cloudflare's always-pass test keys on the staging Worker, so the
//      automated browsers used for testing can vote there (real Turnstile
//      refuses them every time). With --staging-only it stores the real
//      keys on staging instead, to try them there first.
//
// Wrangler's normal login cannot manage Turnstile widgets, so step 1 needs a
// separate Cloudflare API token with one permission: Account → Turnstile →
// Edit, for the account in wrangler.jsonc. Make it at
// https://dash.cloudflare.com/profile/api-tokens and either paste it at the
// prompt (input is hidden) or pass it as TURNSTILE_API_TOKEN. Step 3 uses
// Wrangler's own login, not that token.
//
// Neither the token nor the widget's secret is printed, written to disk, put
// on a command line or handed to Wrangler in its environment; the secret
// reaches `wrangler secret put` on stdin.
//
// Safe to run again: it finds the same widget, keeps its keys and stores the
// same values. Run with `npm run turnstile:setup` (add `-- --staging-only` to
// try it on staging first).

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { ROOT, fail, readConfig } from './ops.mjs';

const WIDGET = 'vectorbench';
const MODE = 'managed';
// No localhost: `wrangler dev` has no Turnstile secrets, so the check is off there.
const DOMAINS = ['vectorbench.ai', 'www.vectorbench.ai', 'staging.vectorbench.ai'];
const TOKENS_PAGE = 'https://dash.cloudflare.com/profile/api-tokens';
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const PER_PAGE = 100;

const USAGE = `Usage: npm run turnstile:setup [-- --staging-only]

Creates (or reuses) the Turnstile widget "${WIDGET}" and stores its keys as the
secrets TURNSTILE_SITE_KEY and TURNSTILE_SECRET on the production Worker, which
switches the bot check on for voting and submissions. Staging gets Cloudflare's
always-pass test keys, so automated test browsers can vote there.

It needs a Cloudflare API token with the permission Account → Turnstile → Edit.
Make one at ${TOKENS_PAGE}
and paste it at the prompt (input is hidden), or set TURNSTILE_API_TOKEN.

Options:
  --staging-only   store the real keys on the staging Worker only
  -h, --help       show this text

Safe to run again.`;

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const unknown = args.filter((arg) => arg !== '--staging-only');
if (unknown.length) fail(`Unknown option: ${unknown.join(' ')}\n\n${USAGE}`);
const stagingOnly = args.includes('--staging-only');

// Values that must never appear in anything this script prints. Every error
// message goes through scrub() in case Cloudflare or Wrangler echoes one back.
const hidden = new Set();
const scrub = (text) => [...hidden].reduce((out, value) => out.split(value).join('[hidden]'), String(text));
const stop = (message) => fail(scrub(message));

const config = readConfig();
const ACCOUNT = config.account_id;
const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/challenges/widgets`;
const NEEDS_PERMISSION = `Cloudflare refused that API token for Turnstile on this account.
It needs the permission Account → Turnstile → Edit, for account ${ACCOUNT}.
Make or edit the token at ${TOKENS_PAGE} and run this again.`;

// `env` is what Wrangler's --env takes; the empty string is production.
const WORKERS = [
  { env: '', name: config.name, arena: 'https://vectorbench.ai/arena' },
  { env: 'staging', name: config.env.staging.name, arena: 'https://staging.vectorbench.ai/arena' },
].filter((worker) => !stagingOnly || worker.env === 'staging');

// Cloudflare's published always-pass test keys
// (developers.cloudflare.com/turnstile/troubleshooting/testing/). The staging
// Worker accepts what they produce; production never does.
const TEST_KEYS = { TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET: '1x0000000000000000000000000000000AA' };
const useTestKeys = (worker) => worker.env === 'staging' && !stagingOnly;

/** Asks a question on the terminal without showing what is typed or pasted. */
function askHidden(question) {
  return new Promise((resolve) => {
    // readline echoes typed characters to its output, so give it one that
    // drops them, and write the question ourselves.
    const silent = new Writable({ write: (chunk, encoding, done) => done() });
    const rl = createInterface({ input: process.stdin, output: silent, terminal: true });
    let answer = '';
    process.stderr.write(question);
    rl.on('line', (line) => {
      answer = line;
      rl.close();
    });
    rl.on('SIGINT', () => {
      rl.close();
      process.exit(130);
    });
    rl.on('close', () => {
      process.stderr.write('\n');
      resolve(answer);
    });
  });
}

async function readToken() {
  let token = process.env.TURNSTILE_API_TOKEN;
  // Nothing started from here should inherit it.
  delete process.env.TURNSTILE_API_TOKEN;
  if (!token) {
    if (!process.stdin.isTTY) {
      fail(`No Cloudflare API token. This script needs one with the permission
Account → Turnstile → Edit; make it at ${TOKENS_PAGE}
Then either:
  - run \`npm run turnstile:setup\` in a terminal and paste the token at the prompt (input is hidden), or
  - set it in the environment for this one command: TURNSTILE_API_TOKEN=... npm run turnstile:setup`);
    }
    token = await askHidden('Cloudflare API token with Account → Turnstile → Edit (input hidden): ');
  }
  token = token.trim();
  if (!token) fail('No token entered.');
  // Checked here because fetch quotes a malformed header value in its error.
  if (!/^[A-Za-z0-9_.-]{20,400}$/.test(token)) {
    fail('That does not look like a Cloudflare API token: expected one run of letters, digits, "-" and "_", with no spaces.');
  }
  hidden.add(token);
  return token;
}

let token;

/** One call to the Turnstile widgets API; returns the whole JSON envelope. */
async function api(method, path = '', body) {
  const label = `${method} /challenges/widgets${path}`;
  let response;
  try {
    response = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Error(`${label}: could not reach the Cloudflare API (${error.cause?.code ?? error.name}).`);
  }
  const json = await response.json().catch(() => ({}));
  if (!response.ok || !json.success) {
    const errors = json.errors ?? [];
    // 10000 authentication error, 10001 unable to authenticate, 9109
    // unauthorized, 6003 and 6111 a token Cloudflare cannot read.
    const refused = [401, 403].includes(response.status) || errors.some((e) => [10000, 10001, 9109, 6003, 6111].includes(e.code));
    if (refused) stop(NEEDS_PERMISSION);
    throw new Error(`${label} → ${response.status} ${errors.map((e) => `${e.code}: ${e.message}`).join('; ')}`.trim());
  }
  return json;
}

/** Every Turnstile widget in the account. The list does not include secrets. */
async function listWidgets() {
  const widgets = [];
  for (let page = 1; ; page++) {
    const { result, result_info: info } = await api('GET', `?page=${page}&per_page=${PER_PAGE}`);
    const rows = result ?? [];
    widgets.push(...rows);
    const total = info?.total_count;
    if (!rows.length || (total != null ? widgets.length >= total : rows.length < PER_PAGE)) return widgets;
  }
}

/** The widget's keys, creating it or widening its domains when needed. */
async function ensureWidget() {
  const matches = (await listWidgets()).filter((widget) => widget.name === WIDGET);
  if (!matches.length) {
    const { result } = await api('POST', '', { name: WIDGET, domains: DOMAINS, mode: MODE });
    return { ...result, how: 'created' };
  }
  if (matches.length > 1) console.log(`Note: ${matches.length} widgets are named "${WIDGET}"; using ${matches[0].sitekey}.`);

  // Only the single-widget read returns the secret.
  const { result: widget } = await api('GET', `/${matches[0].sitekey}`);
  const have = (widget.domains ?? []).map((domain) => domain.toLowerCase());
  const missing = DOMAINS.filter((domain) => !have.includes(domain));
  if (!missing.length) return { ...widget, how: 'reused' };

  // PUT with the whole widget: this API refuses PATCH. Its mode is kept, and
  // so is any domain someone added by hand.
  const domains = [...(widget.domains ?? []), ...missing];
  const { result: updated } = await api('PUT', `/${widget.sitekey}`, { name: widget.name, mode: widget.mode, domains });
  return { ...widget, ...updated, secret: updated?.secret ?? widget.secret, how: `reused, added ${missing.join(', ')}` };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A real secret with a made-up response token is told "invalid-input-response".
// A wrong secret is told "invalid-input-secret". Checking before storing keeps
// a bad value from switching the check on and then failing every visitor.
async function checkSecret(secret) {
  let codes = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    // A widget made a moment ago may take a few seconds to be known everywhere.
    if (attempt > 1) await sleep(3000);
    let json;
    try {
      const response = await fetch(SITEVERIFY, {
        method: 'POST',
        body: new URLSearchParams({ secret, response: 'XXXX.DUMMY.TOKEN.XXXX' }),
        signal: AbortSignal.timeout(30_000),
      });
      json = await response.json();
    } catch (error) {
      codes = [`no answer (${error.cause?.code ?? error.name})`];
      continue;
    }
    codes = Array.isArray(json['error-codes']) ? json['error-codes'] : [];
    if (json.success === false && codes.includes('invalid-input-response') && !codes.includes('invalid-input-secret')) return;
  }
  stop(`Turnstile did not accept the widget's secret (siteverify said: ${codes.join(', ') || 'nothing useful'}).
Nothing was stored on any Worker, so the bot check is unchanged.`);
}

// The project's pinned Wrangler, as in ops.mjs.
const LOCAL_WRANGLER = join(ROOT, 'node_modules/.bin/wrangler');
const WRANGLER = existsSync(LOCAL_WRANGLER) ? LOCAL_WRANGLER : 'wrangler';

// Wrangler must use its own login: the Turnstile token cannot write Worker
// secrets, and an API token in the environment would take over from the login.
function wranglerEnv() {
  const env = { ...process.env, WRANGLER_WRITE_LOGS: 'false', WRANGLER_LOG: 'log', WRANGLER_LOG_SANITIZE: 'true' };
  delete env.TURNSTILE_API_TOKEN;
  delete env.CLOUDFLARE_API_TOKEN;
  return env;
}

/** Runs Wrangler, with `input` on its stdin when given. Nothing it prints is shown. */
function wrangler(wranglerArgs, input) {
  try {
    return execFileSync(WRANGLER, wranglerArgs, {
      cwd: ROOT,
      env: wranglerEnv(),
      input,
      encoding: 'utf8',
      stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const output = `${error.stderr || ''}${error.stdout || ''}`.trim() || error.code || 'failed';
    throw new Error(`wrangler ${wranglerArgs.map((arg) => arg || '""').join(' ')}\n${output}`);
  }
}

/** Names of the secrets on a Worker. Fails if the Worker or the login is missing. */
function secretNames(worker) {
  let out;
  try {
    out = wrangler(['secret', 'list', '--env', worker.env]);
  } catch (error) {
    stop(`Could not list the secrets of the Worker ${worker.name}, so nothing was stored on it.
Check \`npx wrangler whoami\` and that the Worker is deployed.\n\n${error.message}`);
  }
  try {
    return JSON.parse(out.slice(out.indexOf('['))).map((secret) => secret.name);
  } catch {
    return stop(`Could not read the secret list Wrangler printed for the Worker ${worker.name}.`);
  }
}

function putSecret(worker, name, value) {
  try {
    wrangler(['secret', 'put', name, '--env', worker.env], value);
  } catch (error) {
    stop(`Could not store ${name} on the Worker ${worker.name}. Some secrets may already be stored;
fix the problem below and run this again (it is safe to repeat).\n\n${error.message}`);
  }
}

async function main() {
  token = await readToken();

  console.log(`Looking for the Turnstile widget "${WIDGET}"...`);
  const widget = await ensureWidget();
  const { sitekey, secret } = widget;
  if (typeof secret === 'string' && secret) hidden.add(secret);
  if (typeof sitekey !== 'string' || !sitekey || !hidden.has(secret)) {
    stop('Cloudflare answered without the widget\'s site key or secret. Nothing was stored.');
  }

  console.log('Checking that Turnstile accepts the widget\'s secret...');
  await checkSecret(secret);

  // Before any write: `secret put` on a Worker that does not exist would
  // create an empty one, and a missing login should stop us with nothing changed.
  for (const worker of WORKERS) secretNames(worker);

  // The secret first: the Worker needs both, so the check only comes on with
  // the last write.
  for (const name of ['TURNSTILE_SECRET', 'TURNSTILE_SITE_KEY']) {
    const value = name === 'TURNSTILE_SECRET' ? secret : sitekey;
    for (const worker of WORKERS) {
      const test = useTestKeys(worker);
      console.log(`Storing ${test ? 'the test ' : ''}${name} on ${worker.name}...`);
      putSecret(worker, name, test ? TEST_KEYS[name] : value);
    }
  }

  for (const worker of WORKERS) {
    const names = secretNames(worker);
    const absent = ['TURNSTILE_SECRET', 'TURNSTILE_SITE_KEY'].filter((name) => !names.includes(name));
    if (absent.length) stop(`Wrangler reported success, but the Worker ${worker.name} does not list ${absent.join(' or ')}. Run this again.`);
  }

  console.log(`
Widget:   ${WIDGET} (${widget.how})
Site key: ${sitekey}
Domains:  ${(widget.domains ?? DOMAINS).join(', ')}
Secrets:  TURNSTILE_SITE_KEY and TURNSTILE_SECRET stored on ${WORKERS.map((worker) => `${worker.name}${useTestKeys(worker) ? ' (always-pass test keys)' : ''}`).join(' and ')}
`);
  if (stagingOnly) {
    console.log(`The bot check is now ON for voting and submissions on staging only. Vote once in a browser on ${WORKERS[0].arena} to confirm, then run \`npm run turnstile:setup\` without --staging-only for the live site. To switch it off: npx wrangler secret delete TURNSTILE_SECRET --env staging`);
  } else {
    console.log('The bot check is now ON for voting and submissions on the live site, and on staging with test keys that always pass. Vote once in a browser on https://vectorbench.ai/arena to confirm. To switch it off: npx wrangler secret delete TURNSTILE_SECRET --env ""');
  }
}

try {
  await main();
} catch (error) {
  stop(error?.message ?? 'Failed.');
}
